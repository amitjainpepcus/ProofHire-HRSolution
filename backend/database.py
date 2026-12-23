"""
database.py - SQLite persistence for ProofHire (RBAC + User-Scoped Evaluation).

Tables
------
app_users              : ProofHire user profiles, roles (super_admin/admin/interviewer),
                         account status, custom permission overrides, and login timestamps.
role_audit_logs        : Audit history for user creation, role changes, status changes,
                         permission updates, and Super Admin bootstrap events.
job_masters            : Reusable job templates created in the workspace.
jobs                   : Job description snapshots screened against.
candidates             : Uploaded resumes and stored AI evaluations.
interview_assignments  : Candidate-to-interviewer assignments for scoped Interviewer access.
legacy_ownership_audit : Tracks pre-auth legacy rows (user_id IS NULL) without assigning
                         them to arbitrary users.

Safe Migrations:
  * Existing proofhire.db records are preserved (no reset/recreation).
  * New RBAC tables and columns are added safely in-place.
  * Existing non-null user_ids (if any) are migrated to app_users as 'interviewer'
    (never automatically promoted to 'super_admin').
"""

import json
import os
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from permissions import (
    ALL_PERMISSIONS,
    PERMISSION_DESCRIPTIONS,
    PERMISSION_LABELS,
    ROLE_APPROVER,
    ROLE_ADMIN,
    ROLE_INTERVIEWER,
    ROLE_LABELS,
    ROLE_PERMISSIONS,
    ROLE_SUPER_ADMIN,
    SYSTEM_ROLE_DESCRIPTIONS,
    VALID_ROLES,
    normalize_role,
    normalize_role_key,
    parse_custom_permissions,
    resolve_permissions,
    resolve_permissions_with_base,
    validate_permission_ids,
)

DB_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("PROOFHIRE_DB_PATH", os.path.join(DB_DIR, "proofhire.db"))

_CANDIDATE_EXTRA_COLUMNS = {
    "job_id": "INTEGER REFERENCES jobs(id)",
    "evaluation_json": "TEXT",
    "evaluation_status": "TEXT DEFAULT 'pending'",   # pending | llm | heuristic | failed
    "evaluation_model": "TEXT",
    "evaluation_error": "TEXT",
    "evaluated_at": "TIMESTAMP",
    "job_master_id": "INTEGER",
    "job_title_snapshot": "TEXT",
    "job_description_snapshot": "TEXT",
    "user_id": "TEXT",
}

_JOBS_EXTRA_COLUMNS = {
    "job_master_id": "INTEGER REFERENCES job_masters(id)",
    "user_id": "TEXT",
}


def get_db_connection() -> sqlite3.Connection:
    """Connection with dict-like rows. timeout helps when several uploads write at once."""
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _job_masters_needs_migration(cur: sqlite3.Cursor) -> bool:
    """True if job_masters lacks user_id or still enforces a global UNIQUE(job_title)."""
    cols = {row["name"] for row in cur.execute("PRAGMA table_info(job_masters)")}
    if "user_id" not in cols:
        return True
    row = cur.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'job_masters'"
    ).fetchone()
    ddl = (row["sql"] or "") if row else ""
    return "job_title TEXT NOT NULL UNIQUE" in ddl.upper().replace("  ", " ") or (
        "UNIQUE" in ddl.upper() and "USER_ID" not in ddl.upper()
    )


def _migrate_job_masters_per_user(conn: sqlite3.Connection) -> None:
    """
    Rebuild job_masters in place inside a transaction so job_title uniqueness is
    scoped per user while preserving all existing rows and IDs.
    """
    cur = conn.cursor()
    if not _job_masters_needs_migration(cur):
        return

    existing_cols = {row["name"] for row in cur.execute("PRAGMA table_info(job_masters)")}
    user_id_expr = "user_id" if "user_id" in existing_cols else "NULL AS user_id"

    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        cur.execute("""
        CREATE TABLE job_masters_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT,
            job_title TEXT NOT NULL COLLATE NOCASE,
            department TEXT DEFAULT '',
            min_experience REAL,
            max_experience REAL,
            job_overview TEXT DEFAULT '',
            job_description TEXT DEFAULT '',
            key_responsibilities TEXT DEFAULT '[]',
            required_skills TEXT DEFAULT '[]',
            preferred_skills TEXT DEFAULT '[]',
            required_qualifications TEXT DEFAULT '[]',
            preferred_qualifications TEXT DEFAULT '[]',
            additional_requirements TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """)
        cur.execute(f"""
        INSERT INTO job_masters_v2 (
            id, user_id, job_title, department, min_experience, max_experience,
            job_overview, job_description, key_responsibilities,
            required_skills, preferred_skills, required_qualifications,
            preferred_qualifications, additional_requirements, status,
            created_at, updated_at
        )
        SELECT
            id, {user_id_expr}, job_title, department, min_experience, max_experience,
            job_overview, job_description, key_responsibilities,
            required_skills, preferred_skills, required_qualifications,
            preferred_qualifications, additional_requirements, status,
            created_at, updated_at
        FROM job_masters
        """)
        cur.execute("DROP TABLE job_masters")
        cur.execute("ALTER TABLE job_masters_v2 RENAME TO job_masters")
        conn.commit()
        print("[Database] Migrated: job_masters updated to per-user ownership and uniqueness")
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


def _migrate_app_users_role_master(conn: sqlite3.Connection) -> None:
    """
    Safely rebuild app_users in place when the legacy table uses a hardcoded
    role CHECK constraint or lacks role_id, preserving every existing user
    record, ID, role, and custom permission override without resetting data.
    """
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'app_users'"
    ).fetchone()
    ddl = (row["sql"] if row else "") or ""
    if not ddl:
        return
    needs_rebuild = ("CHECK (role IN" in ddl) or ("role_id" not in ddl)
    if not needs_rebuild:
        return

    conn.execute("PRAGMA foreign_keys = OFF")
    cur = conn.cursor()
    try:
        cur.execute("""
        CREATE TABLE app_users_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            supabase_user_id TEXT UNIQUE,
            email TEXT NOT NULL UNIQUE COLLATE NOCASE,
            full_name TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT 'interviewer',
            role_id INTEGER REFERENCES role_masters(id),
            is_active INTEGER NOT NULL DEFAULT 1,
            permissions_json TEXT,
            created_by TEXT,
            last_login_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """)
        cur.execute("""
        INSERT INTO app_users_v2 (
            id, supabase_user_id, email, full_name, role, role_id, is_active,
            permissions_json, created_by, last_login_at, created_at, updated_at
        )
        SELECT id, supabase_user_id, email, full_name, role, NULL, is_active,
               permissions_json, created_by, last_login_at, created_at, updated_at
          FROM app_users
        """)
        cur.execute("DROP TABLE app_users")
        cur.execute("ALTER TABLE app_users_v2 RENAME TO app_users")
        conn.commit()
        print("[Database] Migrated: updated app_users to support dynamic Role Master roles")
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


def _migrate_app_users_approver_role(conn: sqlite3.Connection) -> None:
    """Backward-compatible wrapper for app_users role migration."""
    _migrate_app_users_role_master(conn)


def _seed_default_role_masters(cur: sqlite3.Cursor) -> None:
    """
    Seed the built-in system roles (super_admin, admin, interviewer, approver)
    only if not already present, plus any pre-configured legacy roles on app_users,
    and backfill app_users.role_id without modifying existing users' roles or
    custom permissions.
    """
    for role_key in VALID_ROLES:
        existing = cur.execute(
            "SELECT id FROM role_masters WHERE LOWER(role_key) = LOWER(?)",
            (role_key,),
        ).fetchone()
        if existing is None:
            role_name = ROLE_LABELS.get(role_key, role_key)
            description = SYSTEM_ROLE_DESCRIPTIONS.get(role_key, "")
            cur.execute(
                """
                INSERT INTO role_masters (
                    role_key, role_name, description, is_system, is_active, created_by, updated_by
                ) VALUES (?, ?, ?, 1, 1, 'system', 'system')
                """,
                (role_key, role_name, description),
            )
            rm_id = cur.lastrowid
            base_perms = ROLE_PERMISSIONS.get(role_key, frozenset())
            for perm_id in ALL_PERMISSIONS:
                if perm_id in base_perms:
                    cur.execute(
                        "INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
                        (rm_id, perm_id),
                    )

    # Support any pre-configured role already present on app_users (e.g., hr_executive)
    distinct_user_roles = cur.execute(
        "SELECT DISTINCT LOWER(TRIM(role)) AS role_key FROM app_users WHERE role IS NOT NULL AND TRIM(role) != ''"
    ).fetchall()
    for row in distinct_user_roles:
        rk = row["role_key"]
        if not rk:
            continue
        existing = cur.execute(
            "SELECT id FROM role_masters WHERE LOWER(role_key) = LOWER(?)",
            (rk,),
        ).fetchone()
        if existing is None:
            pretty_name = ROLE_LABELS.get(rk) or " ".join(part.capitalize() for part in rk.split("_"))
            cur.execute(
                """
                INSERT INTO role_masters (
                    role_key, role_name, description, is_system, is_active, created_by, updated_by
                ) VALUES (?, ?, ?, 0, 1, 'migration', 'migration')
                """,
                (rk, pretty_name, f"Migrated existing role '{pretty_name}'."),
            )
            rm_id = cur.lastrowid
            for perm_id in ROLE_PERMISSIONS.get(rk, frozenset()):
                cur.execute(
                    "INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
                    (rm_id, perm_id),
                )

    # Link app_users.role_id to role_masters.id without changing role or permissions_json
    cur.execute(
        """
        UPDATE app_users
           SET role_id = (
               SELECT rm.id
                 FROM role_masters rm
                WHERE LOWER(rm.role_key) = LOWER(app_users.role)
                LIMIT 1
           )
         WHERE role_id IS NULL
        """
    )


def _record_legacy_unclaimed_rows(cur: sqlite3.Cursor) -> None:
    """
    Detect any legacy records with user_id IS NULL and record them in
    legacy_ownership_audit without assigning them to any arbitrary user.
    """
    cur.execute("""
    CREATE TABLE IF NOT EXISTS legacy_ownership_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        table_name TEXT NOT NULL UNIQUE,
        unclaimed_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'unclaimed',
        claimed_by_user_id TEXT,
        notes TEXT DEFAULT '',
        detected_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    for table in ("job_masters", "jobs", "candidates"):
        unclaimed = cur.execute(f"SELECT COUNT(*) FROM {table} WHERE user_id IS NULL").fetchone()[0]
        existing = cur.execute(
            "SELECT id, status, claimed_by_user_id FROM legacy_ownership_audit WHERE table_name = ?",
            (table,),
        ).fetchone()
        if existing is None:
            if unclaimed > 0:
                cur.execute(
                    """
                    INSERT INTO legacy_ownership_audit (table_name, unclaimed_count, status, notes)
                    VALUES (?, ?, 'unclaimed', 'Pre-auth legacy rows preserved unowned; use claim_legacy_records.py after admin review.')
                    """,
                    (table, unclaimed),
                )
        else:
            new_status = "claimed" if unclaimed == 0 else "unclaimed"
            cur.execute(
                """
                UPDATE legacy_ownership_audit
                   SET unclaimed_count = ?,
                       status = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE table_name = ?
                """,
                (unclaimed, new_status, table),
            )


def _migrate_existing_user_roles(cur: sqlite3.Cursor) -> None:
    """
    Safely register any pre-existing non-null user_id owners into app_users
    with least-privilege 'interviewer' role (never auto-promoting to super_admin).
    """
    rows = cur.execute(
        """
        SELECT DISTINCT user_id FROM (
            SELECT user_id FROM job_masters WHERE user_id IS NOT NULL AND TRIM(user_id) != ''
            UNION
            SELECT user_id FROM jobs WHERE user_id IS NOT NULL AND TRIM(user_id) != ''
            UNION
            SELECT user_id FROM candidates WHERE user_id IS NOT NULL AND TRIM(user_id) != ''
        )
        """
    ).fetchall()
    for r in rows:
        uid = r["user_id"]
        exists = cur.execute(
            "SELECT id FROM app_users WHERE supabase_user_id = ?",
            (uid,),
        ).fetchone()
        if not exists:
            placeholder_email = f"{uid}@migrated.proofhire.local"
            cur.execute(
                """
                INSERT OR IGNORE INTO app_users (supabase_user_id, email, full_name, role, is_active, created_by)
                VALUES (?, ?, 'Migrated User', ?, 1, 'system_migration')
                """,
                (uid, placeholder_email, ROLE_INTERVIEWER),
            )
            cur.execute(
                """
                INSERT INTO role_audit_logs (actor_user_id, actor_email, target_email, action, old_value, new_value, details)
                VALUES ('system', 'system', ?, 'user_migrated', NULL, ?, 'Existing user_id migrated to least-privilege interviewer role')
                """,
                (placeholder_email, ROLE_INTERVIEWER),
            )


def _backfill_candidate_interview_rounds(cur: sqlite3.Cursor) -> None:
    """Safely seed candidate_interview_rounds for any pre-existing Part 3 processes."""
    procs = cur.execute(
        """
        SELECT cip.id, cip.candidate_id, cip.job_id, cip.job_master_id,
               cip.workflow_id, cip.workflow_version_id, cip.initiated_by
          FROM candidate_interview_processes cip
         WHERE EXISTS (
             SELECT 1 FROM workflow_rounds wr
              WHERE wr.workflow_version_id = cip.workflow_version_id
                AND COALESCE(wr.is_candidate_specific_additional, 0) = 0
                AND NOT EXISTS (
                    SELECT 1 FROM candidate_interview_rounds cir
                     WHERE cir.process_id = cip.id AND cir.workflow_round_id = wr.id
                )
         )
        """
    ).fetchall()
    for p in procs:
        wr_rows = cur.execute(
            """
            SELECT id, sequence_order, round_name, interview_type,
                   allow_multiple_interviewers, duration_minutes
              FROM workflow_rounds
             WHERE workflow_version_id = ?
               AND COALESCE(is_candidate_specific_additional, 0) = 0
             ORDER BY sequence_order ASC, id ASC
            """,
            (p["workflow_version_id"],),
        ).fetchall()
        for wr in wr_rows:
            cur.execute(
                """
                INSERT OR IGNORE INTO candidate_interview_rounds (
                    process_id, candidate_id, job_id, job_master_id,
                    workflow_id, workflow_version_id, workflow_round_id,
                    sequence_order, round_name, interview_type,
                    allow_multiple_interviewers, default_duration_minutes,
                    duration_minutes, status, created_by, updated_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Not Assigned', ?, ?)
                """,
                (
                    p["id"],
                    p["candidate_id"],
                    p["job_id"],
                    p["job_master_id"],
                    p["workflow_id"],
                    p["workflow_version_id"],
                    wr["id"],
                    wr["sequence_order"],
                    wr["round_name"],
                    wr["interview_type"],
                    wr["allow_multiple_interviewers"],
                    wr["duration_minutes"],
                    wr["duration_minutes"],
                    p["initiated_by"],
                    p["initiated_by"],
                ),
            )


def init_db() -> None:
    """Create tables if needed and safely migrate older databases in place."""
    conn = get_db_connection()
    cur = conn.cursor()

    cur.execute("""
    CREATE TABLE IF NOT EXISTS role_masters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role_key TEXT NOT NULL UNIQUE COLLATE NOCASE,
        role_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        is_system INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_by TEXT,
        updated_by TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS role_permissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role_id INTEGER NOT NULL REFERENCES role_masters(id) ON DELETE CASCADE,
        permission_id TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(role_id, permission_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS app_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        supabase_user_id TEXT UNIQUE,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        full_name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'interviewer',
        role_id INTEGER REFERENCES role_masters(id),
        is_active INTEGER NOT NULL DEFAULT 1,
        permissions_json TEXT,
        created_by TEXT,
        last_login_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)
    conn.commit()
    _migrate_app_users_role_master(conn)
    cur = conn.cursor()

    cur.execute("""
    CREATE TABLE IF NOT EXISTS role_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_user_id TEXT,
        actor_email TEXT,
        target_app_user_id INTEGER,
        target_email TEXT,
        action TEXT NOT NULL,
        old_value TEXT,
        new_value TEXT,
        details TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS job_masters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        job_title TEXT NOT NULL COLLATE NOCASE,
        department TEXT DEFAULT '',
        min_experience REAL,
        max_experience REAL,
        job_overview TEXT DEFAULT '',
        job_description TEXT DEFAULT '',
        key_responsibilities TEXT DEFAULT '[]',
        required_skills TEXT DEFAULT '[]',
        preferred_skills TEXT DEFAULT '[]',
        required_qualifications TEXT DEFAULT '[]',
        preferred_qualifications TEXT DEFAULT '[]',
        additional_requirements TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)
    conn.commit()
    _migrate_job_masters_per_user(conn)

    cur = conn.cursor()
    existing_jm_cols = {row["name"] for row in cur.execute("PRAGMA table_info(job_masters)")}
    for col_name, col_ddl in (
        ("employment_type", "TEXT DEFAULT ''"),
        ("location", "TEXT DEFAULT ''"),
    ):
        if col_name not in existing_jm_cols:
            cur.execute(f"ALTER TABLE job_masters ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added job_masters.{col_name}")
    conn.commit()
    cur.execute("""
    CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        requirements_json TEXT,
        requirements_source TEXT,
        job_master_id INTEGER REFERENCES job_masters(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    existing_jobs = {row["name"] for row in cur.execute("PRAGMA table_info(jobs)")}
    for column, ddl in _JOBS_EXTRA_COLUMNS.items():
        if column not in existing_jobs:
            cur.execute(f"ALTER TABLE jobs ADD COLUMN {column} {ddl}")
            print(f"[Database] Migrated: added jobs.{column}")

    cur.execute("""
    CREATE TABLE IF NOT EXISTS candidates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        filename TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_type TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        resume_text TEXT NOT NULL,
        uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    existing = {row["name"] for row in cur.execute("PRAGMA table_info(candidates)")}
    for column, ddl in _CANDIDATE_EXTRA_COLUMNS.items():
        if column not in existing:
            cur.execute(f"ALTER TABLE candidates ADD COLUMN {column} {ddl}")
            print(f"[Database] Migrated: added candidates.{column}")

    cur.execute("""
    CREATE TABLE IF NOT EXISTS interview_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        interviewer_user_id TEXT NOT NULL,
        assigned_by TEXT,
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(candidate_id, interviewer_user_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS shortlists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        job_title_snapshot TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Shortlisted' CHECK (
            status IN ('Pending Review', 'Shortlisted', 'On Hold', 'Rejected', 'Moved to Interview')
        ),
        notes TEXT DEFAULT '',
        is_removed INTEGER NOT NULL DEFAULT 0,
        removal_reason TEXT DEFAULT '',
        removed_by TEXT,
        removed_by_name TEXT DEFAULT '',
        removed_at TIMESTAMP,
        shortlisted_by TEXT NOT NULL,
        shortlisted_by_name TEXT NOT NULL DEFAULT '',
        shortlisted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_by TEXT NOT NULL,
        updated_by TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(candidate_id, job_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS shortlist_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shortlist_id INTEGER NOT NULL REFERENCES shortlists(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        from_status TEXT,
        to_status TEXT,
        notes TEXT DEFAULT '',
        reason TEXT DEFAULT '',
        changed_by TEXT NOT NULL,
        changed_by_name TEXT NOT NULL DEFAULT '',
        changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_job_masters_user_title
        ON job_masters(COALESCE(user_id, '__legacy__'), job_title COLLATE NOCASE)
        """
    )
    cur.execute("CREATE INDEX IF NOT EXISTS idx_job_masters_user_id ON job_masters(user_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_jobs_user_id ON jobs(user_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_candidates_user_id ON candidates(user_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_app_users_sub ON app_users(supabase_user_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_app_users_role ON app_users(role)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_app_users_role_id ON app_users(role_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_role_masters_key ON role_masters(role_key)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON role_permissions(role_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_assignments_interviewer ON interview_assignments(interviewer_user_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_assignments_candidate ON interview_assignments(candidate_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_shortlists_candidate ON shortlists(candidate_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_shortlists_job ON shortlists(job_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_shortlists_status ON shortlists(status, is_removed)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_shortlist_history_shortlist ON shortlist_history(shortlist_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_shortlist_history_candidate ON shortlist_history(candidate_id)")

    cur.execute("""
    CREATE TABLE IF NOT EXISTS interview_workflows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        job_title_snapshot TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('active', 'inactive')),
        current_version_id INTEGER,
        current_version_number INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_by_name TEXT NOT NULL DEFAULT '',
        updated_by TEXT,
        updated_by_name TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS workflow_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workflow_id INTEGER NOT NULL REFERENCES interview_workflows(id) ON DELETE CASCADE,
        version_number INTEGER NOT NULL CHECK (version_number >= 1),
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        change_note TEXT DEFAULT '',
        created_by TEXT NOT NULL,
        created_by_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(workflow_id, version_number)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS workflow_rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workflow_id INTEGER NOT NULL REFERENCES interview_workflows(id) ON DELETE CASCADE,
        workflow_version_id INTEGER NOT NULL REFERENCES workflow_versions(id) ON DELETE CASCADE,
        sequence_order INTEGER NOT NULL CHECK (sequence_order >= 1),
        round_name TEXT NOT NULL,
        interview_type TEXT NOT NULL,
        description TEXT DEFAULT '',
        duration_minutes INTEGER NOT NULL DEFAULT 45 CHECK (duration_minutes >= 5 AND duration_minutes <= 480),
        is_mandatory INTEGER NOT NULL DEFAULT 1,
        approval_required INTEGER NOT NULL DEFAULT 1,
        allow_multiple_interviewers INTEGER NOT NULL DEFAULT 0,
        scoring_enabled INTEGER NOT NULL DEFAULT 0,
        min_passing_score REAL,
        min_passing_criteria TEXT DEFAULT '',
        written_feedback_mandatory INTEGER NOT NULL DEFAULT 1,
        decision_mandatory INTEGER NOT NULL DEFAULT 1,
        decision_options_json TEXT NOT NULL DEFAULT '["Pass", "Fail", "Hold", "Needs Further Review"]',
        interviewer_instructions TEXT DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(workflow_version_id, sequence_order)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS job_workflow_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_master_id INTEGER NOT NULL REFERENCES job_masters(id) ON DELETE CASCADE,
        workflow_id INTEGER NOT NULL REFERENCES interview_workflows(id) ON DELETE CASCADE,
        is_active INTEGER NOT NULL DEFAULT 1,
        assigned_by TEXT NOT NULL,
        assigned_by_name TEXT NOT NULL DEFAULT '',
        assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        deactivated_at TIMESTAMP,
        UNIQUE(job_master_id, workflow_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS candidate_interview_processes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        shortlist_id INTEGER REFERENCES shortlists(id) ON DELETE SET NULL,
        job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        job_title_snapshot TEXT NOT NULL DEFAULT '',
        workflow_id INTEGER NOT NULL REFERENCES interview_workflows(id) ON DELETE RESTRICT,
        workflow_version_id INTEGER NOT NULL REFERENCES workflow_versions(id) ON DELETE RESTRICT,
        workflow_version_number INTEGER NOT NULL,
        workflow_name_snapshot TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Initialized' CHECK (
            status IN ('Initialized', 'In Progress', 'Completed', 'Cancelled')
        ),
        notes TEXT DEFAULT '',
        initiated_by TEXT NOT NULL,
        initiated_by_name TEXT NOT NULL DEFAULT '',
        initiated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_by TEXT,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(candidate_id, job_id)
    )
    """)

    cur.execute("CREATE INDEX IF NOT EXISTS idx_workflows_job_status ON interview_workflows(job_master_id, status)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_workflow_versions_wf ON workflow_versions(workflow_id, version_number DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_workflow_rounds_ver ON workflow_rounds(workflow_version_id, sequence_order)")
    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_job_active_workflow
        ON job_workflow_assignments(job_master_id)
        WHERE is_active = 1
        """
    )
    cur.execute(
        "CREATE INDEX IF NOT EXISTS idx_cip_candidate_job ON candidate_interview_processes(candidate_id, job_id)"
    )
    cur.execute(
        "CREATE INDEX IF NOT EXISTS idx_cip_workflow_ver ON candidate_interview_processes(workflow_version_id)"
    )

    cur.execute("""
    CREATE TABLE IF NOT EXISTS candidate_interview_rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        process_id INTEGER NOT NULL REFERENCES candidate_interview_processes(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        workflow_id INTEGER NOT NULL REFERENCES interview_workflows(id) ON DELETE RESTRICT,
        workflow_version_id INTEGER NOT NULL REFERENCES workflow_versions(id) ON DELETE RESTRICT,
        workflow_round_id INTEGER NOT NULL REFERENCES workflow_rounds(id) ON DELETE RESTRICT,
        sequence_order INTEGER NOT NULL,
        round_name TEXT NOT NULL,
        interview_type TEXT NOT NULL,
        allow_multiple_interviewers INTEGER NOT NULL DEFAULT 0,
        default_duration_minutes INTEGER NOT NULL DEFAULT 45,
        status TEXT NOT NULL DEFAULT 'Not Assigned' CHECK (
            status IN ('Not Assigned', 'Assigned', 'Scheduled', 'Rescheduled', 'Cancelled', 'In Progress', 'Completed')
        ),
        interview_date TEXT,
        start_time TEXT,
        end_time TEXT,
        duration_minutes INTEGER,
        timezone TEXT DEFAULT 'UTC',
        start_utc TEXT,
        end_utc TEXT,
        interview_mode TEXT CHECK (interview_mode IN ('Online', 'In-person', 'Telephone') OR interview_mode IS NULL),
        meeting_location TEXT DEFAULT '',
        additional_instructions TEXT DEFAULT '',
        cancellation_reason TEXT DEFAULT '',
        cancelled_by TEXT,
        cancelled_at TIMESTAMP,
        assigned_by TEXT,
        assigned_at TIMESTAMP,
        scheduled_by TEXT,
        scheduled_at TIMESTAMP,
        created_by TEXT NOT NULL,
        updated_by TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(process_id, workflow_round_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS interview_round_interviewers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        interviewer_user_id TEXT NOT NULL,
        interviewer_name TEXT NOT NULL DEFAULT '',
        interviewer_email TEXT NOT NULL DEFAULT '',
        is_primary INTEGER NOT NULL DEFAULT 1,
        assignment_notes TEXT DEFAULT '',
        assigned_by TEXT NOT NULL,
        assigned_by_name TEXT NOT NULL DEFAULT '',
        assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(interview_round_id, interviewer_user_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS interview_schedule_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        process_id INTEGER NOT NULL REFERENCES candidate_interview_processes(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        previous_status TEXT,
        new_status TEXT,
        previous_date TEXT,
        previous_start_time TEXT,
        previous_end_time TEXT,
        previous_timezone TEXT,
        new_date TEXT,
        new_start_time TEXT,
        new_end_time TEXT,
        new_timezone TEXT,
        previous_interviewers_json TEXT DEFAULT '[]',
        new_interviewers_json TEXT DEFAULT '[]',
        previous_mode TEXT,
        new_mode TEXT,
        previous_location TEXT DEFAULT '',
        new_location TEXT DEFAULT '',
        reason TEXT DEFAULT '',
        details TEXT DEFAULT '',
        changed_by TEXT NOT NULL,
        changed_by_name TEXT NOT NULL DEFAULT '',
        changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
        interview_round_id INTEGER REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        is_read INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("CREATE INDEX IF NOT EXISTS idx_cir_process ON candidate_interview_rounds(process_id, sequence_order)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_cir_candidate_time ON candidate_interview_rounds(candidate_id, status, start_utc, end_utc)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_iri_interviewer ON interview_round_interviewers(interviewer_user_id, interview_round_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_ish_round ON interview_schedule_history(interview_round_id, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read, id DESC)")

    existing_cir = {row["name"] for row in cur.execute("PRAGMA table_info(candidate_interview_rounds)")}
    for col_name, col_ddl in (
        ("started_at", "TIMESTAMP"),
        ("started_by", "TEXT"),
        ("completed_at", "TIMESTAMP"),
        ("completed_by", "TEXT"),
    ):
        if col_name not in existing_cir:
            cur.execute(f"ALTER TABLE candidate_interview_rounds ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added candidate_interview_rounds.{col_name}")

    cur.execute("""
    CREATE TABLE IF NOT EXISTS interviewer_preparation_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        author_user_id TEXT NOT NULL,
        author_name TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        conduct_data_json TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(interview_round_id, author_user_id)
    )
    """)
    cur.execute(
        "CREATE INDEX IF NOT EXISTS idx_prep_notes_round_author ON interviewer_preparation_notes(interview_round_id, author_user_id)"
    )
    existing_ipn = {r[1] for r in cur.execute("PRAGMA table_info(interviewer_preparation_notes)").fetchall()}
    if "conduct_data_json" not in existing_ipn:
        cur.execute("ALTER TABLE interviewer_preparation_notes ADD COLUMN conduct_data_json TEXT NOT NULL DEFAULT '{}'")
        print("[Database] Migrated: added interviewer_preparation_notes.conduct_data_json")

    for col_name, col_ddl in (
        ("hr_review_status", "TEXT DEFAULT 'Pending Review'"),
        ("has_conflicting_decisions", "INTEGER NOT NULL DEFAULT 0"),
        ("feedback_summary_updated_at", "TIMESTAMP"),
    ):
        if col_name not in existing_cir:
            cur.execute(f"ALTER TABLE candidate_interview_rounds ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added candidate_interview_rounds.{col_name}")

    cur.execute("""
    CREATE TABLE IF NOT EXISTS evaluation_criteria_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_type TEXT NOT NULL DEFAULT 'global',
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE CASCADE,
        workflow_round_id INTEGER REFERENCES workflow_rounds(id) ON DELETE CASCADE,
        category_key TEXT NOT NULL,
        label TEXT NOT NULL,
        description TEXT DEFAULT '',
        evaluation_mode TEXT NOT NULL DEFAULT 'numeric_rating',
        weight REAL NOT NULL DEFAULT 20.0,
        is_required INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS interview_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        process_id INTEGER NOT NULL REFERENCES candidate_interview_processes(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        interviewer_user_id TEXT NOT NULL,
        interviewer_name TEXT NOT NULL DEFAULT '',
        interviewer_email TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Draft',
        feedback_mode TEXT NOT NULL DEFAULT 'detailed',
        overall_rating INTEGER,
        technical_rating INTEGER,
        communication_rating INTEGER,
        problem_solving_rating INTEGER,
        experience_rating INTEGER,
        professionalism_rating INTEGER,
        custom_category_ratings_json TEXT NOT NULL DEFAULT '[]',
        skill_evaluations_json TEXT NOT NULL DEFAULT '[]',
        key_strengths TEXT NOT NULL DEFAULT '',
        areas_of_improvement TEXT NOT NULL DEFAULT '',
        technical_observations TEXT NOT NULL DEFAULT '',
        communication_observations TEXT NOT NULL DEFAULT '',
        experience_observations TEXT NOT NULL DEFAULT '',
        concerns_risks TEXT NOT NULL DEFAULT '',
        questions_asked TEXT NOT NULL DEFAULT '',
        candidate_responses TEXT NOT NULL DEFAULT '',
        supporting_evidence TEXT NOT NULL DEFAULT '',
        additional_comments TEXT NOT NULL DEFAULT '',
        recommended_next_steps TEXT NOT NULL DEFAULT '',
        decision TEXT NOT NULL DEFAULT '',
        calculated_score REAL,
        passing_score_threshold REAL,
        meets_passing_score INTEGER,
        score_decision_disagreement_reason TEXT NOT NULL DEFAULT '',
        revision_count INTEGER NOT NULL DEFAULT 0,
        revision_requested_by TEXT,
        revision_requested_by_name TEXT,
        revision_requested_at TIMESTAMP,
        revision_reason TEXT DEFAULT '',
        submitted_at TIMESTAMP,
        resubmitted_at TIMESTAMP,
        last_saved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(interview_round_id, interviewer_user_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS interview_feedback_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        feedback_id INTEGER NOT NULL REFERENCES interview_feedback(id) ON DELETE CASCADE,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        interviewer_user_id TEXT NOT NULL,
        interviewer_name TEXT NOT NULL DEFAULT '',
        revision_number INTEGER NOT NULL DEFAULT 0,
        action TEXT NOT NULL,
        previous_snapshot_json TEXT DEFAULT '',
        new_snapshot_json TEXT DEFAULT '',
        reason TEXT DEFAULT '',
        actor_user_id TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("CREATE INDEX IF NOT EXISTS idx_ifb_round ON interview_feedback(interview_round_id, status)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_ifb_candidate ON interview_feedback(candidate_id, interviewer_user_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_ifbr_feedback ON interview_feedback_revisions(feedback_id, id DESC)")

    # Part 7 – Feedback & Approval Center Schema & Safe Migrations
    existing_cir = {row["name"] for row in cur.execute("PRAGMA table_info(candidate_interview_rounds)")}
    for col_name, col_ddl in (
        ("approval_status", "TEXT NOT NULL DEFAULT 'Not Required'"),
        ("progression_status", "TEXT NOT NULL DEFAULT 'Locked'"),
        ("approved_at", "TIMESTAMP"),
        ("approved_by", "TEXT"),
        ("hold_reason", "TEXT DEFAULT ''"),
        ("resumed_by", "TEXT"),
        ("resumed_at", "TIMESTAMP"),
        ("approval_revision_cycle", "INTEGER NOT NULL DEFAULT 0"),
    ):
        if col_name not in existing_cir:
            cur.execute(f"ALTER TABLE candidate_interview_rounds ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added candidate_interview_rounds.{col_name}")

    existing_ifb = {row["name"] for row in cur.execute("PRAGMA table_info(interview_feedback)")}
    for col_name, col_ddl in (
        ("feedback_mode", "TEXT NOT NULL DEFAULT 'detailed'"),
        ("supporting_evidence", "TEXT NOT NULL DEFAULT ''"),
        ("approval_status", "TEXT NOT NULL DEFAULT 'Not Required'"),
        ("approval_revision_cycle", "INTEGER NOT NULL DEFAULT 0"),
        ("approved_at", "TIMESTAMP"),
        ("hold_reason", "TEXT DEFAULT ''"),
    ):
        if col_name not in existing_ifb:
            cur.execute(f"ALTER TABLE interview_feedback ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added interview_feedback.{col_name}")

    cur.execute("""
    CREATE TABLE IF NOT EXISTS approval_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workflow_id INTEGER NOT NULL REFERENCES interview_workflows(id) ON DELETE CASCADE,
        workflow_version_id INTEGER NOT NULL REFERENCES workflow_versions(id) ON DELETE CASCADE,
        workflow_round_id INTEGER NOT NULL REFERENCES workflow_rounds(id) ON DELETE CASCADE UNIQUE,
        approval_required INTEGER NOT NULL DEFAULT 1,
        approval_mode TEXT NOT NULL DEFAULT 'parallel',
        approval_requirement TEXT NOT NULL DEFAULT 'all',
        quorum_count INTEGER NOT NULL DEFAULT 1 CHECK (quorum_count >= 1),
        approver_roles_json TEXT NOT NULL DEFAULT '[]',
        approver_user_ids_json TEXT NOT NULL DEFAULT '[]',
        require_approval_comment INTEGER NOT NULL DEFAULT 0,
        require_rejection_reason INTEGER NOT NULL DEFAULT 1,
        allow_interviewer_self_approval INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS approval_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        process_id INTEGER NOT NULL REFERENCES candidate_interview_processes(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        feedback_id INTEGER NOT NULL REFERENCES interview_feedback(id) ON DELETE CASCADE,
        approver_user_id TEXT NOT NULL,
        approver_name TEXT NOT NULL DEFAULT '',
        approver_email TEXT NOT NULL DEFAULT '',
        approver_role TEXT NOT NULL DEFAULT '',
        sequence_order INTEGER NOT NULL DEFAULT 1 CHECK (sequence_order >= 1),
        assignment_status TEXT NOT NULL DEFAULT 'Pending',
        assigned_by TEXT NOT NULL,
        assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(feedback_id, approver_user_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS approval_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        feedback_id INTEGER NOT NULL REFERENCES interview_feedback(id) ON DELETE CASCADE,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        process_id INTEGER NOT NULL REFERENCES candidate_interview_processes(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        approver_user_id TEXT NOT NULL,
        approver_name TEXT NOT NULL DEFAULT '',
        revision_cycle INTEGER NOT NULL DEFAULT 0,
        action TEXT NOT NULL,
        decision_status TEXT NOT NULL,
        comment TEXT DEFAULT '',
        reason TEXT DEFAULT '',
        decided_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(feedback_id, approver_user_id, revision_cycle)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS approval_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
        process_id INTEGER NOT NULL REFERENCES candidate_interview_processes(id) ON DELETE CASCADE,
        interview_round_id INTEGER NOT NULL REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        round_name TEXT NOT NULL DEFAULT '',
        feedback_id INTEGER NOT NULL REFERENCES interview_feedback(id) ON DELETE CASCADE,
        approver_user_id TEXT NOT NULL,
        approver_name TEXT NOT NULL DEFAULT '',
        previous_status TEXT DEFAULT '',
        new_status TEXT NOT NULL,
        action TEXT NOT NULL,
        comment TEXT DEFAULT '',
        reason TEXT DEFAULT '',
        details TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("CREATE INDEX IF NOT EXISTS idx_ar_round ON approval_rules(workflow_round_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_aa_approver ON approval_assignments(approver_user_id, assignment_status, feedback_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_arec_feedback ON approval_records(feedback_id, revision_cycle)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_ah_feedback ON approval_history(feedback_id, id DESC)")

    # Part 8: Safe migration on workflow_rounds for candidate-specific additional interview requests
    existing_wr_cols = {row["name"] for row in cur.execute("PRAGMA table_info(workflow_rounds)")}
    for col_name, col_ddl in (
        ("is_candidate_specific_additional", "INTEGER NOT NULL DEFAULT 0"),
        ("candidate_process_id", "INTEGER"),
    ):
        if col_name not in existing_wr_cols:
            cur.execute(f"ALTER TABLE workflow_rounds ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added workflow_rounds.{col_name}")

    # Part 8: Final Hiring Review & Selection tables
    cur.execute("""
    CREATE TABLE IF NOT EXISTS final_hiring_approval_configs (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        approval_required INTEGER NOT NULL DEFAULT 0,
        approval_mode TEXT NOT NULL DEFAULT 'parallel' CHECK (approval_mode IN ('sequential', 'parallel')),
        approval_requirement TEXT NOT NULL DEFAULT 'all' CHECK (approval_requirement IN ('all', 'quorum')),
        quorum_count INTEGER NOT NULL DEFAULT 1 CHECK (quorum_count >= 1),
        approver_roles_json TEXT NOT NULL DEFAULT '["super_admin"]',
        approver_user_ids_json TEXT NOT NULL DEFAULT '[]',
        require_decision_comment INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT,
        updated_by_name TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)
    cur.execute(
        """
        INSERT OR IGNORE INTO final_hiring_approval_configs (
            id, approval_required, approval_mode, approval_requirement, quorum_count,
            approver_roles_json, approver_user_ids_json, require_decision_comment
        ) VALUES (1, 0, 'parallel', 'all', 1, '["super_admin"]', '[]', 1)
        """
    )

    cur.execute("""
    CREATE TABLE IF NOT EXISTS final_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        process_id INTEGER NOT NULL REFERENCES candidate_interview_processes(id) ON DELETE CASCADE,
        job_title_snapshot TEXT NOT NULL DEFAULT '',
        department_snapshot TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Ready for Final Review' CHECK (
            status IN (
                'Ready for Final Review',
                'Under Final Review',
                'Decision Pending',
                'Selected',
                'Rejected',
                'On Hold',
                'Talent Pool'
            )
        ),
        assigned_reviewer_id TEXT,
        assigned_reviewer_name TEXT NOT NULL DEFAULT '',
        assigned_by TEXT,
        assigned_at TIMESTAMP,
        management_reviewer_id TEXT,
        management_reviewer_name TEXT NOT NULL DEFAULT '',
        management_review_required INTEGER NOT NULL DEFAULT 0,
        management_review_status TEXT NOT NULL DEFAULT '',
        management_review_comments TEXT NOT NULL DEFAULT '',
        recommendation TEXT NOT NULL DEFAULT '',
        final_review_comments TEXT NOT NULL DEFAULT '',
        overall_suitability TEXT NOT NULL DEFAULT '',
        role_specific_suitability TEXT NOT NULL DEFAULT '',
        experience_suitability TEXT NOT NULL DEFAULT '',
        skill_suitability TEXT NOT NULL DEFAULT '',
        communication_suitability TEXT NOT NULL DEFAULT '',
        collaboration_observations TEXT NOT NULL DEFAULT '',
        compensation_expectations TEXT NOT NULL DEFAULT '',
        availability_notice_period TEXT NOT NULL DEFAULT '',
        additional_considerations TEXT NOT NULL DEFAULT '',
        rejection_category TEXT NOT NULL DEFAULT '',
        decision_reason TEXT NOT NULL DEFAULT '',
        additional_interview_objective TEXT NOT NULL DEFAULT '',
        approval_status TEXT NOT NULL DEFAULT 'Not Required' CHECK (
            approval_status IN ('Not Required', 'Pending Approval', 'In Review', 'Approved', 'Rejected')
        ),
        approval_cycle INTEGER NOT NULL DEFAULT 0,
        current_decision TEXT NOT NULL DEFAULT '',
        decision_by TEXT,
        decision_by_name TEXT NOT NULL DEFAULT '',
        decision_at TIMESTAMP,
        hold_reason TEXT NOT NULL DEFAULT '',
        resumed_by TEXT,
        resumed_at TIMESTAMP,
        talent_pool_reason TEXT NOT NULL DEFAULT '',
        talent_pool_notes TEXT NOT NULL DEFAULT '',
        talent_pool_added_at TIMESTAMP,
        draft_saved_at TIMESTAMP,
        draft_saved_by TEXT,
        started_at TIMESTAMP,
        started_by TEXT,
        submitted_at TIMESTAMP,
        submitted_by TEXT,
        submitted_by_name TEXT NOT NULL DEFAULT '',
        version_number INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        updated_by TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(candidate_id, job_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS final_review_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        final_review_id INTEGER NOT NULL REFERENCES final_reviews(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        assignee_user_id TEXT NOT NULL,
        assignee_name TEXT NOT NULL DEFAULT '',
        assignee_email TEXT NOT NULL DEFAULT '',
        assignment_role TEXT NOT NULL DEFAULT 'reviewer' CHECK (
            assignment_role IN ('reviewer', 'management_reviewer', 'final_approver')
        ),
        sequence_order INTEGER NOT NULL DEFAULT 1 CHECK (sequence_order >= 1),
        status TEXT NOT NULL DEFAULT 'Assigned',
        assigned_by TEXT NOT NULL,
        assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(final_review_id, assignee_user_id, assignment_role)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS final_hiring_decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        final_review_id INTEGER NOT NULL REFERENCES final_reviews(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        version_number INTEGER NOT NULL DEFAULT 1,
        decision_type TEXT NOT NULL CHECK (
            decision_type IN (
                'Select / Hire',
                'Reject',
                'Keep in Talent Pool',
                'On Hold',
                'Request Additional Interview',
                'Request Management Review'
            )
        ),
        status_after TEXT NOT NULL,
        rejection_category TEXT NOT NULL DEFAULT '',
        decision_reason TEXT NOT NULL DEFAULT '',
        decision_comment TEXT NOT NULL DEFAULT '',
        decision_by TEXT NOT NULL,
        decision_by_name TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        superseded_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS final_hiring_approvals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        final_review_id INTEGER NOT NULL REFERENCES final_reviews(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        approval_cycle INTEGER NOT NULL DEFAULT 1,
        approver_user_id TEXT NOT NULL,
        approver_name TEXT NOT NULL DEFAULT '',
        approver_email TEXT NOT NULL DEFAULT '',
        approver_role TEXT NOT NULL DEFAULT '',
        sequence_order INTEGER NOT NULL DEFAULT 1 CHECK (sequence_order >= 1),
        status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Waiting', 'Pending', 'Approved', 'Rejected')),
        comment TEXT NOT NULL DEFAULT '',
        decided_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(final_review_id, approval_cycle, approver_user_id)
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS final_hiring_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        final_review_id INTEGER NOT NULL REFERENCES final_reviews(id) ON DELETE CASCADE,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
        process_id INTEGER REFERENCES candidate_interview_processes(id) ON DELETE SET NULL,
        actor_user_id TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        previous_status TEXT NOT NULL DEFAULT '',
        new_status TEXT NOT NULL,
        comments TEXT NOT NULL DEFAULT '',
        details TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("CREATE INDEX IF NOT EXISTS idx_fr_status ON final_reviews(status, updated_at DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_fr_job ON final_reviews(job_master_id, job_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_fra_review ON final_review_assignments(final_review_id, assignee_user_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_fhd_review ON final_hiring_decisions(final_review_id, version_number DESC)")
    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_fhd_active_selected
        ON final_hiring_decisions(candidate_id, job_id)
        WHERE is_active = 1 AND decision_type = 'Select / Hire'
        """
    )
    cur.execute("CREATE INDEX IF NOT EXISTS idx_fha_approver ON final_hiring_approvals(approver_user_id, status, final_review_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_fhh_review ON final_hiring_history(final_review_id, id DESC)")

    # Part 9: Hiring Workflow Assistant (Multi-Agent System) tables
    cur.execute("""
    CREATE TABLE IF NOT EXISTS assistant_monitoring_configs (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        monitoring_interval_minutes INTEGER NOT NULL DEFAULT 15 CHECK (monitoring_interval_minutes >= 1 AND monitoring_interval_minutes <= 1440),
        screening_backlog_threshold INTEGER NOT NULL DEFAULT 3 CHECK (screening_backlog_threshold >= 1),
        overdue_grace_minutes INTEGER NOT NULL DEFAULT 30 CHECK (overdue_grace_minutes >= 0),
        idle_job_days INTEGER NOT NULL DEFAULT 7 CHECK (idle_job_days >= 1),
        auto_refresh_enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TIMESTAMP,
        updated_by TEXT,
        updated_by_name TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)
    cur.execute(
        """
        INSERT OR IGNORE INTO assistant_monitoring_configs (
            id, monitoring_interval_minutes, screening_backlog_threshold, overdue_grace_minutes, idle_job_days, auto_refresh_enabled
        ) VALUES (1, 15, 3, 30, 7, 1)
        """
    )

    cur.execute("""
    CREATE TABLE IF NOT EXISTS agent_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_key TEXT NOT NULL DEFAULT '',
        agent_name TEXT NOT NULL,
        task_name TEXT NOT NULL,
        task_type TEXT NOT NULL,
        candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        interview_round_id INTEGER REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'Pending' CHECK (
            status IN ('Pending', 'Running', 'Completed', 'Failed', 'Requires Human Review')
        ),
        triggered_by TEXT NOT NULL,
        triggered_by_name TEXT NOT NULL DEFAULT '',
        result_summary TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL DEFAULT '{}',
        error_details TEXT NOT NULL DEFAULT '',
        started_at TIMESTAMP,
        completed_at TIMESTAMP,
        retry_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS agent_activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
        agent_name TEXT NOT NULL,
        task_name TEXT NOT NULL,
        candidate_id INTEGER,
        job_master_id INTEGER,
        status TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        error_details TEXT NOT NULL DEFAULT '',
        actor_user_id TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS assistant_recommendations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dedup_key TEXT NOT NULL UNIQUE,
        agent_name TEXT NOT NULL,
        priority TEXT NOT NULL CHECK (priority IN ('High', 'Medium', 'Low')),
        stage TEXT NOT NULL,
        task_title TEXT NOT NULL,
        issue_summary TEXT NOT NULL,
        recommended_action TEXT NOT NULL,
        reason TEXT NOT NULL,
        target_screen TEXT NOT NULL,
        candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        interview_round_id INTEGER REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        feedback_id INTEGER REFERENCES interview_feedback(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'Active' CHECK (
            status IN ('Active', 'Dismissed', 'Resolved', 'Action Prepared', 'Completed')
        ),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS assistant_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT 'Hiring Assistant Session',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS assistant_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        sender TEXT NOT NULL CHECK (sender IN ('user', 'assistant')),
        question TEXT NOT NULL DEFAULT '',
        answer_text TEXT NOT NULL DEFAULT '',
        structured_response_json TEXT NOT NULL DEFAULT '{}',
        agent_used TEXT NOT NULL DEFAULT '',
        model_used TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS assistant_candidate_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER NOT NULL UNIQUE REFERENCES candidates(id) ON DELETE CASCADE,
        source_fingerprint TEXT NOT NULL DEFAULT '',
        summary_json TEXT NOT NULL DEFAULT '{}',
        model_used TEXT NOT NULL DEFAULT '',
        generated_by TEXT NOT NULL,
        generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS assistant_action_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        user_name TEXT NOT NULL DEFAULT '',
        action_type TEXT NOT NULL CHECK (
            action_type IN (
                'assign_interviewer',
                'prepare_schedule_request',
                'prepare_feedback_followup',
                'prepare_approval_reminder',
                'prepare_candidate_review',
                'prepare_final_review',
                'prepare_email_draft'
            )
        ),
        candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        interview_round_id INTEGER REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        feedback_id INTEGER REFERENCES interview_feedback(id) ON DELETE CASCADE,
        action_title TEXT NOT NULL,
        target_label TEXT NOT NULL DEFAULT '',
        expected_result TEXT NOT NULL DEFAULT '',
        action_payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'Pending Confirmation' CHECK (
            status IN ('Pending Confirmation', 'Executed', 'Cancelled', 'Failed')
        ),
        execution_result TEXT NOT NULL DEFAULT '',
        confirmed_by TEXT,
        confirmed_at TIMESTAMP,
        cancelled_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS assistant_action_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action_request_id INTEGER REFERENCES assistant_action_requests(id) ON DELETE CASCADE,
        actor_user_id TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        event_type TEXT NOT NULL,
        action_type TEXT NOT NULL,
        candidate_id INTEGER,
        details TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_tasks_dedup
        ON agent_tasks(task_key)
        WHERE task_key != '' AND status IN ('Pending', 'Running')
        """
    )
    cur.execute("CREATE INDEX IF NOT EXISTS idx_at_status ON agent_tasks(status, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_aal_created ON agent_activity_logs(id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_arec_status ON assistant_recommendations(status, priority, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_am_conv ON assistant_messages(conversation_id, id ASC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_aar_user ON assistant_action_requests(user_id, status, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_aah_req ON assistant_action_history(action_request_id, id DESC)")

    # Phase 12B: Central Assistant Conversation Context & Voice Input Metadata
    existing_ac_cols = {row["name"] for row in cur.execute("PRAGMA table_info(assistant_conversations)")}
    for col_name, col_ddl in (
        ("context_screen", "TEXT NOT NULL DEFAULT ''"),
        ("context_job_master_id", "INTEGER"),
        ("context_candidate_id", "INTEGER"),
        ("context_round_id", "INTEGER"),
        ("is_archived", "INTEGER NOT NULL DEFAULT 0"),
    ):
        if col_name not in existing_ac_cols:
            cur.execute(f"ALTER TABLE assistant_conversations ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added assistant_conversations.{col_name}")

    existing_am_cols = {row["name"] for row in cur.execute("PRAGMA table_info(assistant_messages)")}
    for col_name, col_ddl in (
        ("input_mode", "TEXT NOT NULL DEFAULT 'text'"),
        ("context_json", "TEXT NOT NULL DEFAULT '{}'"),
    ):
        if col_name not in existing_am_cols:
            cur.execute(f"ALTER TABLE assistant_messages ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added assistant_messages.{col_name}")

    cur.execute("CREATE INDEX IF NOT EXISTS idx_ac_user ON assistant_conversations(user_id, is_archived, updated_at DESC)")

    # Part 10: Smart Notifications, Preferences, Rules, Scheduled Reminders, Escalations & Delivery Logs
    existing_notif_cols = {row["name"] for row in cur.execute("PRAGMA table_info(notifications)")}
    for col_name, col_ddl in (
        ("category", "TEXT NOT NULL DEFAULT 'Recruitment'"),
        ("priority", "TEXT NOT NULL DEFAULT 'Medium'"),
        ("related_entity_type", "TEXT NOT NULL DEFAULT ''"),
        ("related_entity_id", "INTEGER"),
        ("action_screen", "TEXT NOT NULL DEFAULT 'notifications'"),
        ("action_label", "TEXT NOT NULL DEFAULT 'Open'"),
        ("is_reminder", "INTEGER NOT NULL DEFAULT 0"),
        ("action_required", "INTEGER NOT NULL DEFAULT 0"),
        ("is_archived", "INTEGER NOT NULL DEFAULT 0"),
        ("archived_at", "TIMESTAMP"),
        ("read_at", "TIMESTAMP"),
        ("idempotency_key", "TEXT NOT NULL DEFAULT ''"),
    ):
        if col_name not in existing_notif_cols:
            cur.execute(f"ALTER TABLE notifications ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added notifications.{col_name}")

    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_idem
        ON notifications(user_id, idempotency_key)
        WHERE idempotency_key != ''
        """
    )

    cur.execute("""
    CREATE TABLE IF NOT EXISTS notification_preferences (
        user_id TEXT PRIMARY KEY,
        recruitment_enabled INTEGER NOT NULL DEFAULT 1,
        interview_enabled INTEGER NOT NULL DEFAULT 1,
        feedback_enabled INTEGER NOT NULL DEFAULT 1,
        approval_enabled INTEGER NOT NULL DEFAULT 1,
        final_hiring_enabled INTEGER NOT NULL DEFAULT 1,
        assistant_enabled INTEGER NOT NULL DEFAULT 1,
        in_app_enabled INTEGER NOT NULL DEFAULT 1,
        in_app_reminders_enabled INTEGER NOT NULL DEFAULT 1,
        browser_push_enabled INTEGER NOT NULL DEFAULT 0,
        interview_reminder_minutes_json TEXT NOT NULL DEFAULT '[1440, 120, 30, 15]',
        feedback_reminder_hours INTEGER NOT NULL DEFAULT 12,
        approval_reminder_hours INTEGER NOT NULL DEFAULT 24,
        quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
        quiet_hours_start TEXT NOT NULL DEFAULT '22:00',
        quiet_hours_end TEXT NOT NULL DEFAULT '08:00',
        timezone TEXT NOT NULL DEFAULT 'UTC',
        daily_summary_enabled INTEGER NOT NULL DEFAULT 1,
        last_daily_summary_date TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS notification_rules (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        interview_intervals_json TEXT NOT NULL DEFAULT '[1440, 120, 30, 15]',
        feedback_reminder_hours INTEGER NOT NULL DEFAULT 12,
        feedback_repeat_hours INTEGER NOT NULL DEFAULT 24,
        feedback_escalation_hours INTEGER NOT NULL DEFAULT 36,
        approval_reminder_hours INTEGER NOT NULL DEFAULT 24,
        approval_repeat_hours INTEGER NOT NULL DEFAULT 36,
        approval_escalation_hours INTEGER NOT NULL DEFAULT 48,
        scheduling_escalation_hours INTEGER NOT NULL DEFAULT 48,
        final_review_reminder_hours INTEGER NOT NULL DEFAULT 48,
        max_reminders INTEGER NOT NULL DEFAULT 3,
        scheduler_interval_seconds INTEGER NOT NULL DEFAULT 60,
        use_business_days INTEGER NOT NULL DEFAULT 0,
        default_quiet_hours_start TEXT NOT NULL DEFAULT '',
        default_quiet_hours_end TEXT NOT NULL DEFAULT '',
        mandatory_categories_json TEXT NOT NULL DEFAULT '["Approval", "Final Hiring"]',
        escalation_enabled INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT,
        updated_by_name TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)
    existing_rule_cols = {row["name"] for row in cur.execute("PRAGMA table_info(notification_rules)")}
    for col_name, col_ddl in (
        ("final_review_reminder_hours", "INTEGER NOT NULL DEFAULT 48"),
        ("escalation_enabled", "INTEGER NOT NULL DEFAULT 1"),
    ):
        if col_name not in existing_rule_cols:
            cur.execute(f"ALTER TABLE notification_rules ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added notification_rules.{col_name}")
    cur.execute(
        """
        INSERT OR IGNORE INTO notification_rules (
            id, interview_intervals_json, feedback_reminder_hours, feedback_repeat_hours,
            feedback_escalation_hours, approval_reminder_hours, approval_repeat_hours,
            approval_escalation_hours, scheduling_escalation_hours, final_review_reminder_hours,
            max_reminders, scheduler_interval_seconds, mandatory_categories_json, escalation_enabled
        ) VALUES (1, '[1440, 120, 30, 15]', 12, 24, 36, 24, 36, 48, 48, 48, 3, 60, '["Approval", "Final Hiring"]', 1)
        """
    )

    cur.execute("""
    CREATE TABLE IF NOT EXISTS scheduled_reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
        interview_round_id INTEGER REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
        reminder_type TEXT NOT NULL,
        event_type TEXT NOT NULL DEFAULT 'interview_approaching',
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Interview',
        priority TEXT NOT NULL DEFAULT 'High',
        action_screen TEXT NOT NULL DEFAULT 'my-interviews',
        action_label TEXT NOT NULL DEFAULT 'Open Interview',
        related_entity_type TEXT NOT NULL DEFAULT 'interview_round',
        related_entity_id INTEGER,
        scheduled_for_utc TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Sent', 'Cancelled', 'Failed')),
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        idempotency_key TEXT NOT NULL DEFAULT '',
        error_details TEXT NOT NULL DEFAULT '',
        executed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)
    existing_sr_cols = {row["name"] for row in cur.execute("PRAGMA table_info(scheduled_reminders)")}
    for col_name, col_ddl in (
        ("event_type", "TEXT NOT NULL DEFAULT 'interview_approaching'"),
        ("max_retries", "INTEGER NOT NULL DEFAULT 3"),
        ("error_details", "TEXT NOT NULL DEFAULT ''"),
        ("idempotency_key", "TEXT NOT NULL DEFAULT ''"),
    ):
        if col_name not in existing_sr_cols:
            cur.execute(f"ALTER TABLE scheduled_reminders ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added scheduled_reminders.{col_name}")

    cur.execute("""
    CREATE TABLE IF NOT EXISTS notification_escalations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        escalation_key TEXT NOT NULL UNIQUE,
        escalation_type TEXT NOT NULL,
        related_entity_type TEXT NOT NULL,
        related_entity_id INTEGER NOT NULL,
        candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
        target_user_id TEXT NOT NULL,
        escalated_to_role TEXT NOT NULL,
        level INTEGER NOT NULL DEFAULT 1,
        reason TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS notification_delivery_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        notification_id INTEGER REFERENCES notifications(id) ON DELETE SET NULL,
        user_id TEXT NOT NULL,
        event_type TEXT NOT NULL DEFAULT '',
        channel TEXT NOT NULL DEFAULT 'in_app',
        delivery_status TEXT NOT NULL DEFAULT 'Sent',
        error_details TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)
    existing_ndl_cols = {row["name"] for row in cur.execute("PRAGMA table_info(notification_delivery_logs)")}
    for col_name, col_ddl in (
        ("event_type", "TEXT NOT NULL DEFAULT ''"),
        ("delivery_status", "TEXT NOT NULL DEFAULT 'Sent'"),
        ("error_details", "TEXT NOT NULL DEFAULT ''"),
    ):
        if col_name not in existing_ndl_cols:
            cur.execute(f"ALTER TABLE notification_delivery_logs ADD COLUMN {col_name} {col_ddl}")
            print(f"[Database] Migrated: added notification_delivery_logs.{col_name}")

    cur.execute("CREATE INDEX IF NOT EXISTS idx_sr_due ON scheduled_reminders(status, scheduled_for_utc)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_sr_round ON scheduled_reminders(interview_round_id, status)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_ne_cand ON notification_escalations(candidate_id, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_ndl_user ON notification_delivery_logs(user_id, id DESC)")

    # Part 11: Safe migration for assistant_action_requests CHECK constraint to support prepare_email_draft
    aar_ddl_row = cur.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'assistant_action_requests'"
    ).fetchone()
    if aar_ddl_row and "prepare_email_draft" not in (aar_ddl_row["sql"] or ""):
        cur.execute("PRAGMA foreign_keys = OFF")
        cur.execute("""
        CREATE TABLE assistant_action_requests_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            user_name TEXT NOT NULL DEFAULT '',
            action_type TEXT NOT NULL CHECK (
                action_type IN (
                    'assign_interviewer',
                    'prepare_schedule_request',
                    'prepare_feedback_followup',
                    'prepare_approval_reminder',
                    'prepare_candidate_review',
                    'prepare_final_review',
                    'prepare_email_draft'
                )
            ),
            candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
            job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
            interview_round_id INTEGER REFERENCES candidate_interview_rounds(id) ON DELETE CASCADE,
            feedback_id INTEGER REFERENCES interview_feedback(id) ON DELETE CASCADE,
            action_title TEXT NOT NULL,
            target_label TEXT NOT NULL DEFAULT '',
            expected_result TEXT NOT NULL DEFAULT '',
            action_payload_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'Pending Confirmation' CHECK (
                status IN ('Pending Confirmation', 'Executed', 'Cancelled', 'Failed')
            ),
            execution_result TEXT NOT NULL DEFAULT '',
            confirmed_by TEXT,
            confirmed_at TIMESTAMP,
            cancelled_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """)
        cur.execute("INSERT INTO assistant_action_requests_new SELECT * FROM assistant_action_requests")
        cur.execute("DROP TABLE assistant_action_requests")
        cur.execute("ALTER TABLE assistant_action_requests_new RENAME TO assistant_action_requests")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_aar_user ON assistant_action_requests(user_id, status, id DESC)")
        cur.execute("PRAGMA foreign_keys = ON")
        print("[Database] Migrated: extended assistant_action_requests.action_type for prepare_email_draft")

    # Part 11: Email Communication (Development Mode – Mock Provider, Templates, Outbox, Rules, Settings, History)
    cur.execute("""
    CREATE TABLE IF NOT EXISTS email_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        template_key TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Candidate',
        subject_template TEXT NOT NULL,
        body_template TEXT NOT NULL,
        variables_json TEXT NOT NULL DEFAULT '[]',
        is_active INTEGER NOT NULL DEFAULT 1,
        is_system_default INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_by_name TEXT NOT NULL DEFAULT 'System',
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_by_name TEXT NOT NULL DEFAULT 'System',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS email_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient_email TEXT NOT NULL,
        recipient_name TEXT NOT NULL DEFAULT '',
        recipient_role TEXT NOT NULL DEFAULT 'candidate',
        subject TEXT NOT NULL,
        body_text TEXT NOT NULL,
        body_html TEXT NOT NULL DEFAULT '',
        template_id INTEGER REFERENCES email_templates(id) ON DELETE SET NULL,
        template_name TEXT NOT NULL DEFAULT '',
        template_key TEXT NOT NULL DEFAULT '',
        candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
        job_master_id INTEGER REFERENCES job_masters(id) ON DELETE SET NULL,
        job_title_snapshot TEXT NOT NULL DEFAULT '',
        interview_round_id INTEGER REFERENCES candidate_interview_rounds(id) ON DELETE SET NULL,
        trigger_source TEXT NOT NULL DEFAULT 'manual_composer',
        event_type TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Draft' CHECK (
            status IN ('Draft', 'Queued', 'Simulated', 'Cancelled', 'Failed')
        ),
        provider_mode TEXT NOT NULL DEFAULT 'development',
        provider_name TEXT NOT NULL DEFAULT 'MockEmailProvider',
        provider_message_id TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL DEFAULT '',
        error_details TEXT NOT NULL DEFAULT '',
        cancelled_by TEXT,
        cancelled_at TIMESTAMP,
        simulated_at TIMESTAMP,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_by_name TEXT NOT NULL DEFAULT 'System',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS email_automation_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_key TEXT NOT NULL UNIQUE,
        event_label TEXT NOT NULL,
        template_key TEXT NOT NULL,
        is_enabled INTEGER NOT NULL DEFAULT 1,
        default_status TEXT NOT NULL DEFAULT 'Simulated' CHECK (default_status IN ('Simulated', 'Draft', 'Queued')),
        recipient_type TEXT NOT NULL DEFAULT 'candidate',
        description TEXT NOT NULL DEFAULT '',
        updated_by TEXT,
        updated_by_name TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS email_provider_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mode TEXT NOT NULL DEFAULT 'development' CHECK (mode IN ('development', 'production')),
        active_provider TEXT NOT NULL DEFAULT 'mock' CHECK (active_provider IN ('mock', 'smtp', 'resend', 'sendgrid')),
        provider_configured INTEGER NOT NULL DEFAULT 0,
        provider_verified INTEGER NOT NULL DEFAULT 0,
        from_name TEXT NOT NULL DEFAULT 'ProofHire Recruiting',
        from_email TEXT NOT NULL DEFAULT 'noreply@proofhire.local',
        company_name TEXT NOT NULL DEFAULT 'ProofHire',
        reply_to_email TEXT NOT NULL DEFAULT '',
        smtp_host_placeholder TEXT NOT NULL DEFAULT '',
        smtp_port_placeholder INTEGER NOT NULL DEFAULT 587,
        smtp_username_placeholder TEXT NOT NULL DEFAULT '',
        api_provider_region_placeholder TEXT NOT NULL DEFAULT 'us',
        status_message TEXT NOT NULL DEFAULT 'Email provider is not configured.',
        updated_by TEXT,
        updated_by_name TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("""
    CREATE TABLE IF NOT EXISTS email_event_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        outbox_id INTEGER NOT NULL REFERENCES email_outbox(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        action TEXT NOT NULL,
        previous_status TEXT NOT NULL DEFAULT '',
        new_status TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        actor_user_id TEXT NOT NULL DEFAULT 'system',
        actor_name TEXT NOT NULL DEFAULT 'System',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cur.execute("CREATE INDEX IF NOT EXISTS idx_eo_status ON email_outbox(status, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_eo_cand ON email_outbox(candidate_id, id DESC)")
    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_eo_idem
        ON email_outbox(idempotency_key)
        WHERE idempotency_key != ''
        """
    )
    cur.execute("CREATE INDEX IF NOT EXISTS idx_eeh_outbox ON email_event_history(outbox_id, id DESC)")

    cur.execute(
        """
        INSERT OR IGNORE INTO email_provider_settings (
            id, mode, active_provider, provider_configured, provider_verified,
            from_name, from_email, company_name, status_message
        ) VALUES (1, 'development', 'mock', 0, 0, 'ProofHire Recruiting', 'noreply@proofhire.local', 'ProofHire', 'Email provider is not configured.')
        """
    )

    default_templates = [
        (
            "application_received",
            "Application Received",
            "Candidate",
            "Application received for {{job_title}} at {{company_name}}",
            "Hi {{candidate_name}},\n\nThank you for submitting your application for the {{job_title}} role at {{company_name}}. Our recruiting team has received your resume and will review your qualifications shortly.\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","company_name","recruiter_name"]',
        ),
        (
            "candidate_shortlisted",
            "Candidate Shortlisted",
            "Candidate",
            "Update on your {{job_title}} application at {{company_name}}",
            "Hi {{candidate_name}},\n\nGreat news! You have been shortlisted for the {{job_title}} position at {{company_name}}. Our team will follow up with next steps regarding your interview schedule.\n\nNotes: {{notes}}\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","company_name","recruiter_name","notes"]',
        ),
        (
            "interview_invitation",
            "Interview Invitation",
            "Interview",
            "Interview Invitation: {{job_title}} ({{round_name}}) on {{interview_date}}",
            "Hi {{candidate_name}},\n\nWe are pleased to invite you to the {{round_name}} interview for the {{job_title}} role at {{company_name}}.\n\nDate: {{interview_date}}\nTime: {{interview_time}} ({{timezone}})\nMode: {{interview_mode}}\nLocation / Link: {{meeting_location}}\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","round_name","interview_date","interview_time","timezone","interview_mode","meeting_location","company_name","recruiter_name"]',
        ),
        (
            "interview_rescheduled",
            "Interview Rescheduled",
            "Interview",
            "Interview Rescheduled: {{job_title}} ({{round_name}})",
            "Hi {{candidate_name}},\n\nYour {{round_name}} interview for {{job_title}} at {{company_name}} has been rescheduled.\n\nNew Date: {{interview_date}}\nNew Time: {{interview_time}} ({{timezone}})\nMode: {{interview_mode}}\nLocation / Link: {{meeting_location}}\nDetails: {{notes}}\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","round_name","interview_date","interview_time","timezone","interview_mode","meeting_location","notes","company_name","recruiter_name"]',
        ),
        (
            "interview_cancelled",
            "Interview Cancelled",
            "Interview",
            "Interview Cancelled: {{job_title}} ({{round_name}})",
            "Hi {{candidate_name}},\n\nPlease note that your {{round_name}} interview for {{job_title}} at {{company_name}} has been cancelled.\n\nReason: {{decision_reason}}\n\nOur recruiting team will contact you with any updated scheduling details.\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","round_name","decision_reason","company_name","recruiter_name"]',
        ),
        (
            "interview_reminder",
            "Interview Reminder",
            "Interview",
            "Reminder: Upcoming {{round_name}} for {{job_title}} on {{interview_date}}",
            "Hi {{candidate_name}},\n\nThis is a friendly reminder about your upcoming {{round_name}} interview for {{job_title}} at {{company_name}}.\n\nDate: {{interview_date}}\nTime: {{interview_time}} ({{timezone}})\nMode: {{interview_mode}}\nLocation / Link: {{meeting_location}}\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","round_name","interview_date","interview_time","timezone","interview_mode","meeting_location","company_name","recruiter_name"]',
        ),
        (
            "feedback_reminder",
            "Feedback Reminder",
            "Feedback",
            "Action Required: Interview feedback pending for {{candidate_name}} ({{round_name}})",
            "Hi {{interviewer_name}},\n\nPlease submit your interview evaluation feedback for {{candidate_name}} ({{job_title}} - {{round_name}}) in ProofHire.\n\nDetails: {{notes}}\n\nThank you,\n{{recruiter_name}}\n{{company_name}}",
            '["interviewer_name","candidate_name","job_title","round_name","notes","recruiter_name","company_name"]',
        ),
        (
            "additional_interview_required",
            "Additional Interview Required",
            "Interview",
            "Next Step: Additional interview round for {{job_title}} at {{company_name}}",
            "Hi {{candidate_name}},\n\nThank you for your time in the interview process for {{job_title}} at {{company_name}}. Our hiring team would like to schedule an additional interview round ({{round_name}}) to discuss: {{notes}}.\n\nWe will share scheduling details shortly.\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","round_name","notes","company_name","recruiter_name"]',
        ),
        (
            "candidate_selected",
            "Candidate Selected",
            "Decision",
            "Exciting Update: Your {{job_title}} application at {{company_name}}",
            "Hi {{candidate_name}},\n\nCongratulations! You have been selected for the {{job_title}} position at {{company_name}}.\n\nNext steps and official documentation details will be coordinated by our recruiting team.\n\nNotes: {{decision_reason}}\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","company_name","decision_reason","recruiter_name"]',
        ),
        (
            "candidate_rejected",
            "Candidate Rejected",
            "Decision",
            "Update regarding your {{job_title}} application at {{company_name}}",
            "Hi {{candidate_name}},\n\nThank you for interviewing for the {{job_title}} position at {{company_name}}. After careful consideration, we will not be moving forward with your application at this time.\n\nWe appreciate your time and wish you the best in your career.\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","company_name","recruiter_name"]',
        ),
        (
            "talent_pool",
            "Talent Pool",
            "Decision",
            "Future opportunities for {{job_title}} at {{company_name}}",
            "Hi {{candidate_name}},\n\nThank you for speaking with us regarding the {{job_title}} role at {{company_name}}. While we are not advancing immediately, we would love to keep your profile in our Talent Pool for upcoming openings.\n\nNotes: {{notes}}\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}",
            '["candidate_name","job_title","company_name","notes","recruiter_name"]',
        ),
        (
            "internal_hr_notification",
            "Internal HR Notification",
            "Internal",
            "Internal HR Update: {{candidate_name}} ({{job_title}})",
            "Hello Recruiting Team,\n\nInternal update for {{candidate_name}} regarding {{job_title}} at {{company_name}}:\n\n{{notes}}\n\nTriggered by: {{recruiter_name}}",
            '["candidate_name","job_title","company_name","notes","recruiter_name"]',
        ),
    ]
    for tpl_key, name, cat, subj, body, vars_json in default_templates:
        cur.execute(
            """
            INSERT OR IGNORE INTO email_templates (
                template_key, name, category, subject_template, body_template,
                variables_json, is_active, is_system_default
            ) VALUES (?, ?, ?, ?, ?, ?, 1, 1)
            """,
            (tpl_key, name, cat, subj, body, vars_json),
        )

    default_rules = [
        ("application_received", "Candidate Application Received", "application_received", 1, "Simulated", "candidate", "Generate confirmation record when candidate resume is uploaded."),
        ("candidate_shortlisted", "Candidate Shortlisted", "candidate_shortlisted", 1, "Simulated", "candidate", "Generate shortlist update email when candidate is shortlisted."),
        ("interview_scheduled", "Interview Scheduled", "interview_invitation", 1, "Simulated", "candidate", "Generate interview invitation when a round is scheduled."),
        ("interview_rescheduled", "Interview Rescheduled", "interview_rescheduled", 1, "Simulated", "candidate", "Generate updated invitation when an interview is rescheduled."),
        ("interview_cancelled", "Interview Cancelled", "interview_cancelled", 1, "Simulated", "candidate", "Generate cancellation notice when an interview is cancelled."),
        ("interview_reminder", "Interview Reminder Due", "interview_reminder", 1, "Simulated", "candidate", "Generate interview reminder record when scheduled reminder fires."),
        ("feedback_reminder", "Feedback Pending Reminder", "feedback_reminder", 1, "Simulated", "interviewer", "Generate interviewer reminder when feedback is overdue."),
        ("additional_interview_requested", "Additional Interview Requested", "additional_interview_required", 1, "Simulated", "candidate", "Generate candidate notice when Final Review requests an additional round."),
        ("final_decision_selected", "Final Decision: Selected", "candidate_selected", 1, "Draft", "candidate", "Generate reviewable selection email Draft when candidate is marked Selected."),
        ("final_decision_rejected", "Final Decision: Rejected", "candidate_rejected", 1, "Draft", "candidate", "Generate reviewable rejection email Draft when candidate is marked Rejected."),
        ("final_decision_talent_pool", "Final Decision: Talent Pool", "talent_pool", 1, "Draft", "candidate", "Generate reviewable talent pool email Draft when candidate is placed in Talent Pool."),
    ]
    for ev_key, ev_lbl, tpl_k, en, def_st, rec_t, desc in default_rules:
        cur.execute(
            """
            INSERT OR IGNORE INTO email_automation_rules (
                event_key, event_label, template_key, is_enabled, default_status, recipient_type, description
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (ev_key, ev_lbl, tpl_k, en, def_st, rec_t, desc),
        )

    # Part 12: Centralized Append-Only Audit Logs & Candidate Timeline Events
    cur.execute("""
    CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        audit_uuid TEXT NOT NULL UNIQUE,
        actor_user_id TEXT NOT NULL DEFAULT 'system',
        actor_name TEXT NOT NULL DEFAULT 'System',
        action TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'System',
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL DEFAULT '',
        candidate_id INTEGER,
        job_master_id INTEGER,
        previous_value_json TEXT NOT NULL DEFAULT '',
        new_value_json TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'User' CHECK (source IN ('User', 'System', 'Assistant')),
        correlation_id TEXT NOT NULL DEFAULT '',
        dedup_key TEXT NOT NULL DEFAULT '',
        created_at_utc TEXT NOT NULL
    )
    """)
    cur.execute("CREATE INDEX IF NOT EXISTS idx_al_created ON audit_logs(created_at_utc DESC, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_al_cat_act ON audit_logs(category, action)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_al_actor ON audit_logs(actor_user_id, created_at_utc DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_al_cand ON audit_logs(candidate_id, created_at_utc DESC)")
    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_al_dedup
        ON audit_logs(dedup_key)
        WHERE dedup_key != ''
        """
    )
    cur.execute(
        """
        CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
        BEFORE UPDATE ON audit_logs
        BEGIN
            SELECT RAISE(ABORT, 'Audit logs are append-only and cannot be updated.');
        END
        """
    )
    cur.execute(
        """
        CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
        BEFORE DELETE ON audit_logs
        BEGIN
            SELECT RAISE(ABORT, 'Audit logs are append-only and cannot be deleted.');
        END
        """
    )

    cur.execute("""
    CREATE TABLE IF NOT EXISTS candidate_timeline_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id INTEGER,
        job_master_id INTEGER,
        job_title_snapshot TEXT NOT NULL DEFAULT '',
        interview_round_id INTEGER,
        round_name TEXT NOT NULL DEFAULT '',
        event_type TEXT NOT NULL,
        event_title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        actor_user_id TEXT NOT NULL DEFAULT 'system',
        actor_name TEXT NOT NULL DEFAULT 'System',
        source TEXT NOT NULL DEFAULT 'User' CHECK (source IN ('User', 'System', 'Assistant')),
        related_entity_type TEXT NOT NULL DEFAULT '',
        related_entity_id TEXT NOT NULL DEFAULT '',
        target_screen TEXT NOT NULL DEFAULT '',
        dedup_key TEXT NOT NULL DEFAULT '',
        occurred_at_utc TEXT NOT NULL
    )
    """)
    cur.execute("CREATE INDEX IF NOT EXISTS idx_cte_cand_time ON candidate_timeline_events(candidate_id, occurred_at_utc DESC, id DESC)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_cte_cand_job ON candidate_timeline_events(candidate_id, job_id, job_master_id)")
    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_cte_dedup
        ON candidate_timeline_events(dedup_key)
        WHERE dedup_key != ''
        """
    )

    _backfill_candidate_interview_rounds(cur)

    _record_legacy_unclaimed_rows(cur)
    _migrate_existing_user_roles(cur)
    _seed_default_role_masters(cur)

    conn.commit()
    conn.close()
    print(f"[Database] SQLite database initialized at: {DB_PATH}")


# ----------------------------------------------------------------------------
# Legacy Ownership Review & Admin Claiming
# ----------------------------------------------------------------------------

def get_legacy_ownership_summary() -> Dict[str, Any]:
    """Inspect unclaimed legacy rows (user_id IS NULL) for admin review."""
    conn = get_db_connection()
    summary: Dict[str, Any] = {"tables": {}}
    for table in ("job_masters", "jobs", "candidates"):
        count = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE user_id IS NULL").fetchone()[0]
        summary["tables"][table] = int(count)
    audits = [dict(r) for r in conn.execute("SELECT * FROM legacy_ownership_audit ORDER BY table_name").fetchall()]
    conn.close()
    summary["audits"] = audits
    return summary


def claim_legacy_records(target_user_id: str, tables: Optional[List[str]] = None) -> Dict[str, int]:
    """
    Admin-reviewed utility to assign legacy unowned rows (user_id IS NULL) to a
    verified Supabase user_id. Never called automatically during normal requests.
    """
    uid = (target_user_id or "").strip()
    if not uid:
        raise ValueError("target_user_id is required.")

    allowed_tables = ("job_masters", "jobs", "candidates")
    selected = tuple(t for t in (tables or allowed_tables) if t in allowed_tables)
    if not selected:
        raise ValueError("No valid tables specified.")

    conn = get_db_connection()
    cur = conn.cursor()
    updated_counts: Dict[str, int] = {}
    try:
        for table in selected:
            res = cur.execute(f"UPDATE {table} SET user_id = ? WHERE user_id IS NULL", (uid,))
            updated_counts[table] = res.rowcount
            cur.execute(
                """
                INSERT INTO legacy_ownership_audit (table_name, unclaimed_count, status, claimed_by_user_id, notes)
                VALUES (?, 0, 'claimed', ?, 'Assigned via admin claim_legacy_records.')
                ON CONFLICT(table_name) DO UPDATE SET
                    unclaimed_count = 0,
                    status = 'claimed',
                    claimed_by_user_id = excluded.claimed_by_user_id,
                    notes = excluded.notes,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (table, uid),
            )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    return updated_counts


# ----------------------------------------------------------------------------
# RBAC User Management, Role Master & Audit Logging
# ----------------------------------------------------------------------------

class RoleAssignedError(ValueError):
    """Raised when attempting to deactivate or delete a role with assigned users."""

    def __init__(self, message: str, assigned_user_count: int):
        super().__init__(message)
        self.assigned_user_count = assigned_user_count


def _order_permissions(perms: Any) -> List[str]:
    pset = {str(p).strip() for p in (perms or []) if str(p).strip() in ALL_PERMISSIONS}
    return [p for p in ALL_PERMISSIONS if p in pset]


def _load_role_master_lookup(cur: sqlite3.Cursor) -> Tuple[Dict[int, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """Load all role_masters and their role_permissions indexed by id and lower(role_key)."""
    by_id: Dict[int, Dict[str, Any]] = {}
    by_key: Dict[str, Dict[str, Any]] = {}
    try:
        rows = cur.execute("SELECT * FROM role_masters ORDER BY is_system DESC, id ASC").fetchall()
    except sqlite3.OperationalError:
        return by_id, by_key

    perm_rows = cur.execute("SELECT role_id, permission_id FROM role_permissions").fetchall()
    perms_by_role: Dict[int, List[str]] = {}
    for pr in perm_rows:
        perms_by_role.setdefault(int(pr["role_id"]), []).append(pr["permission_id"])

    for r in rows:
        item = dict(r)
        rid = int(item["id"])
        item["is_system"] = bool(item.get("is_system", 0))
        item["is_active"] = bool(item.get("is_active", 1))
        item["permissions"] = _order_permissions(perms_by_role.get(rid, []))
        by_id[rid] = item
        by_key[(item.get("role_key") or "").strip().lower()] = item
    return by_id, by_key


def _row_to_app_user(
    row: Optional[sqlite3.Row],
    role_lookup: Optional[Tuple[Dict[int, Dict[str, Any]], Dict[str, Dict[str, Any]]]] = None,
) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    data = dict(row)
    raw_perms = data.pop("permissions_json", None)
    custom = parse_custom_permissions(raw_perms)
    data["is_active"] = bool(data.get("is_active", 1))
    data["custom_permissions"] = custom

    role_key = (data.get("role") or ROLE_INTERVIEWER).strip().lower()
    role_id = data.get("role_id")
    rm = None
    if role_lookup is not None:
        by_id, by_key = role_lookup
        if role_id is not None and int(role_id) in by_id:
            rm = by_id[int(role_id)]
        else:
            rm = by_key.get(role_key)
    else:
        conn = get_db_connection()
        try:
            by_id, by_key = _load_role_master_lookup(conn.cursor())
            if role_id is not None and int(role_id) in by_id:
                rm = by_id[int(role_id)]
            else:
                rm = by_key.get(role_key)
        finally:
            conn.close()

    if rm is not None:
        base_perms = rm["permissions"]
        data["role"] = rm["role_key"]
        data["role_id"] = rm["id"]
        data["role_name"] = rm["role_name"]
        data["role_is_active"] = rm["is_active"]
        data["role_permissions"] = list(base_perms)
        data["permissions"] = sorted(resolve_permissions_with_base(base_perms, rm["role_key"], custom))
    else:
        fallback_base = sorted(ROLE_PERMISSIONS.get(role_key, frozenset()))
        data["role"] = role_key
        data["role_id"] = role_id
        data["role_name"] = ROLE_LABELS.get(role_key, role_key)
        data["role_is_active"] = True
        data["role_permissions"] = fallback_base
        data["permissions"] = sorted(resolve_permissions_with_base(fallback_base, role_key, custom))
    return data


def _log_audit(
    cur: sqlite3.Cursor,
    *,
    action: str,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
    target_app_user_id: Optional[int] = None,
    target_email: Optional[str] = None,
    old_value: Optional[str] = None,
    new_value: Optional[str] = None,
    details: str = "",
) -> None:
    cur.execute(
        """
        INSERT INTO role_audit_logs (
            actor_user_id, actor_email, target_app_user_id, target_email,
            action, old_value, new_value, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (actor_user_id, actor_email, target_app_user_id, target_email, action, old_value, new_value, details),
    )
    _safe_log_audit_tx(
        cur,
        action=action,
        category="User Management",
        entity_type="app_user",
        entity_id=target_app_user_id or (target_email or ""),
        actor_user_id=actor_user_id or "system",
        actor_name=actor_email or actor_user_id or "System",
        previous_value=old_value,
        new_value=new_value,
        reason=details,
        source="User",
    )


def _should_refresh_login_ts(last_login_raw: Optional[str]) -> bool:
    if not last_login_raw:
        return True
    try:
        parsed = datetime.strptime(last_login_raw, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) - parsed > timedelta(minutes=5)
    except ValueError:
        return True


def _display_name_from_email(email: str) -> str:
    local = (email or "").split("@")[0]
    parts = [p for p in local.replace(".", " ").replace("_", " ").replace("-", " ").split() if p]
    return " ".join(p.capitalize() for p in parts) or "User"


def sync_authenticated_user(
    supabase_user_id: str,
    email: Optional[str] = None,
    full_name: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Resolve or safely register the authenticated Supabase user in SQLite app_users.
    - Never trusts role/status from client payloads.
    - Links pre-created (Add User) email rows on first Supabase sign-in.
    - Defaults newly self-registered users to least-privilege 'interviewer'.
    - Promotes only if BOOTSTRAP_SUPER_ADMIN_EMAIL matches AND no super_admin exists yet.
    """
    uid = _require_user_id(supabase_user_id)
    cleaned_email = (email or "").strip().lower()
    cleaned_name = (full_name or "").strip()

    conn = get_db_connection()
    cur = conn.cursor()

    row = cur.execute("SELECT * FROM app_users WHERE supabase_user_id = ?", (uid,)).fetchone()
    if row is None and cleaned_email:
        by_email = cur.execute(
            "SELECT * FROM app_users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?))",
            (cleaned_email,),
        ).fetchone()
        if by_email is not None:
            if not by_email["supabase_user_id"]:
                cur.execute(
                    """
                    UPDATE app_users
                       SET supabase_user_id = ?,
                           full_name = CASE WHEN TRIM(full_name) = '' THEN ? ELSE full_name END,
                           last_login_at = CURRENT_TIMESTAMP,
                           updated_at = CURRENT_TIMESTAMP
                     WHERE id = ?
                    """,
                    (uid, cleaned_name or _display_name_from_email(cleaned_email), by_email["id"]),
                )
                _log_audit(
                    cur,
                    action="user_identity_linked",
                    actor_user_id=uid,
                    actor_email=cleaned_email,
                    target_app_user_id=by_email["id"],
                    target_email=by_email["email"],
                    new_value=uid,
                    details="Linked pre-provisioned user account on Supabase sign-in",
                )
                conn.commit()
                row = cur.execute("SELECT * FROM app_users WHERE id = ?", (by_email["id"],)).fetchone()
            else:
                row = by_email

    if row is None:
        effective_email = cleaned_email or f"{uid}@user.proofhire.local"
        effective_name = cleaned_name or _display_name_from_email(effective_email)
        bootstrap_email = (os.environ.get("BOOTSTRAP_SUPER_ADMIN_EMAIL") or "").strip().lower()
        existing_super_admins = cur.execute(
            "SELECT COUNT(*) FROM app_users WHERE role = ?",
            (ROLE_SUPER_ADMIN,),
        ).fetchone()[0]
        assigned_role = ROLE_INTERVIEWER
        if bootstrap_email and cleaned_email and cleaned_email == bootstrap_email and existing_super_admins == 0:
            assigned_role = ROLE_SUPER_ADMIN

        rm_row = cur.execute(
            "SELECT id FROM role_masters WHERE LOWER(role_key) = LOWER(?)",
            (assigned_role,),
        ).fetchone()
        assigned_role_id = int(rm_row["id"]) if rm_row else None

        cur.execute(
            """
            INSERT INTO app_users (
                supabase_user_id, email, full_name, role, role_id, is_active, created_by, last_login_at
            ) VALUES (?, ?, ?, ?, ?, 1, 'supabase_auth', CURRENT_TIMESTAMP)
            """,
            (uid, effective_email, effective_name, assigned_role, assigned_role_id),
        )
        new_id = cur.lastrowid
        if assigned_role == ROLE_SUPER_ADMIN:
            _log_audit(
                cur,
                action="super_admin_bootstrapped",
                actor_user_id=uid,
                actor_email=effective_email,
                target_app_user_id=new_id,
                target_email=effective_email,
                new_value=ROLE_SUPER_ADMIN,
                details="Initial Super Admin bootstrapped via BOOTSTRAP_SUPER_ADMIN_EMAIL",
            )
        conn.commit()
        row = cur.execute("SELECT * FROM app_users WHERE id = ?", (new_id,)).fetchone()
    else:
        updates = []
        params: List[Any] = []
        if cleaned_email and (row["email"] or "").endswith(".local"):
            updates.append("email = ?")
            params.append(cleaned_email)
        if cleaned_name and not (row["full_name"] or "").strip():
            updates.append("full_name = ?")
            params.append(cleaned_name)
        if _should_refresh_login_ts(row["last_login_at"]):
            updates.append("last_login_at = CURRENT_TIMESTAMP")
        if updates:
            updates.append("updated_at = CURRENT_TIMESTAMP")
            params.append(row["id"])
            cur.execute(f"UPDATE app_users SET {', '.join(updates)} WHERE id = ?", tuple(params))
            conn.commit()
            row = cur.execute("SELECT * FROM app_users WHERE id = ?", (row["id"],)).fetchone()

    role_lookup = _load_role_master_lookup(cur)
    conn.close()
    return _row_to_app_user(row, role_lookup) or {}


def _resolve_role_master_for_assignment(
    cur: sqlite3.Cursor,
    role_key_or_id: Any,
    *,
    require_active: bool = True,
) -> Dict[str, Any]:
    """Resolve a Role Master row by ID or role_key for user assignment."""
    if isinstance(role_key_or_id, int) or (isinstance(role_key_or_id, str) and role_key_or_id.strip().isdigit()):
        rid = int(role_key_or_id)
        rm = cur.execute("SELECT * FROM role_masters WHERE id = ?", (rid,)).fetchone()
    else:
        rk = (str(role_key_or_id or "")).strip().lower()
        if not rk:
            raise ValueError("Role is required.")
        rm = cur.execute(
            "SELECT * FROM role_masters WHERE LOWER(role_key) = LOWER(?)",
            (rk,),
        ).fetchone()
    if rm is None:
        raise ValueError(f"Role '{role_key_or_id}' does not exist in User Role Master.")
    item = dict(rm)
    item["is_system"] = bool(item.get("is_system", 0))
    item["is_active"] = bool(item.get("is_active", 1))
    if require_active and not item["is_active"]:
        raise ValueError(f"Role '{item['role_name']}' is inactive and cannot be assigned.")
    return item


def list_app_users(
    search: Optional[str] = None,
    role: Optional[str] = None,
    status: Optional[str] = None,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cur = conn.cursor()
    role_lookup = _load_role_master_lookup(cur)
    rows = cur.execute("SELECT * FROM app_users ORDER BY created_at DESC, id DESC").fetchall()
    conn.close()
    items = [_row_to_app_user(r, role_lookup) for r in rows]

    if role and role != "all":
        target_role = str(role).strip().lower()
        _, by_key = role_lookup
        if by_key and target_role not in by_key and target_role not in VALID_ROLES:
            raise ValueError(f"Invalid role '{role}'.")
        items = [u for u in items if (u["role"] or "").lower() == target_role]
    if status == "active":
        items = [u for u in items if u["is_active"]]
    elif status == "inactive":
        items = [u for u in items if not u["is_active"]]
    if search and search.strip():
        q = search.strip().lower()
        items = [
            u
            for u in items
            if q in (u.get("full_name") or "").lower()
            or q in (u.get("email") or "").lower()
            or q in (u.get("role") or "").lower()
            or q in (u.get("role_name") or "").lower()
        ]
    return items


def get_app_user_by_id(app_user_id: int) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cur = conn.cursor()
    role_lookup = _load_role_master_lookup(cur)
    row = cur.execute("SELECT * FROM app_users WHERE id = ?", (app_user_id,)).fetchone()
    conn.close()
    return _row_to_app_user(row, role_lookup)


def get_app_user_by_supabase_id(supabase_user_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cur = conn.cursor()
    role_lookup = _load_role_master_lookup(cur)
    row = cur.execute("SELECT * FROM app_users WHERE supabase_user_id = ?", (supabase_user_id,)).fetchone()
    conn.close()
    return _row_to_app_user(row, role_lookup)


def get_app_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cur = conn.cursor()
    role_lookup = _load_role_master_lookup(cur)
    row = cur.execute(
        "SELECT * FROM app_users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?))",
        (email,),
    ).fetchone()
    conn.close()
    return _row_to_app_user(row, role_lookup)


def create_app_user(
    *,
    full_name: str,
    email: str,
    role: str,
    role_id: Optional[int] = None,
    is_active: bool = True,
    custom_permissions: Optional[Dict[str, List[str]]] = None,
    supabase_user_id: Optional[str] = None,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> Dict[str, Any]:
    cleaned_email = email.strip().lower()
    cleaned_name = full_name.strip()
    perms_norm = parse_custom_permissions(custom_permissions)
    perms_json = json.dumps(perms_norm) if (perms_norm["granted"] or perms_norm["revoked"]) else None

    conn = get_db_connection()
    cur = conn.cursor()
    rm = _resolve_role_master_for_assignment(
        cur,
        role_id if role_id is not None else role,
        require_active=True,
    )
    normalized_role = rm["role_key"]
    assigned_role_id = rm["id"]

    cur.execute(
        """
        INSERT INTO app_users (
            supabase_user_id, email, full_name, role, role_id, is_active, permissions_json, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            supabase_user_id.strip() if supabase_user_id and supabase_user_id.strip() else None,
            cleaned_email,
            cleaned_name,
            normalized_role,
            assigned_role_id,
            1 if is_active else 0,
            perms_json,
            actor_user_id or "super_admin",
        ),
    )
    new_id = cur.lastrowid
    _log_audit(
        cur,
        action="user_created",
        actor_user_id=actor_user_id,
        actor_email=actor_email,
        target_app_user_id=new_id,
        target_email=cleaned_email,
        new_value=json.dumps({"role": normalized_role, "role_id": assigned_role_id, "is_active": bool(is_active)}),
        details=f"Created user {cleaned_name or cleaned_email} with role {rm['role_name']} ({normalized_role})",
    )
    conn.commit()
    conn.close()
    return get_app_user_by_id(new_id) or {}


def _count_active_super_admins(cur: sqlite3.Cursor, exclude_app_user_id: Optional[int] = None) -> int:
    if exclude_app_user_id is not None:
        return cur.execute(
            "SELECT COUNT(*) FROM app_users WHERE role = ? AND is_active = 1 AND id != ?",
            (ROLE_SUPER_ADMIN, exclude_app_user_id),
        ).fetchone()[0]
    return cur.execute(
        "SELECT COUNT(*) FROM app_users WHERE role = ? AND is_active = 1",
        (ROLE_SUPER_ADMIN,),
    ).fetchone()[0]


def update_app_user(
    app_user_id: int,
    *,
    full_name: Optional[str] = None,
    email: Optional[str] = None,
    role: Optional[str] = None,
    role_id: Optional[int] = None,
    is_active: Optional[bool] = None,
    custom_permissions: Optional[Dict[str, List[str]]] = None,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    current = get_app_user_by_id(app_user_id)
    if not current:
        return None

    conn = get_db_connection()
    cur = conn.cursor()

    next_name = full_name.strip() if full_name is not None else current["full_name"]
    next_email = email.strip().lower() if email is not None else current["email"]
    next_active = bool(is_active) if is_active is not None else current["is_active"]

    if role_id is not None or role is not None:
        target_ident: Any = role_id if role_id is not None else role
        is_changing_role = (
            (role_id is not None and role_id != current.get("role_id"))
            or (role is not None and str(role).strip().lower() != (current.get("role") or "").lower())
        )
        rm = _resolve_role_master_for_assignment(
            cur,
            target_ident,
            require_active=is_changing_role,
        )
        next_role = rm["role_key"]
        next_role_id = rm["id"]
        next_role_name = rm["role_name"]
    else:
        next_role = current["role"]
        next_role_id = current.get("role_id")
        next_role_name = current.get("role_name") or next_role

    role_changed = next_role.lower() != (current["role"] or "").lower()
    if custom_permissions is not None:
        next_perms = parse_custom_permissions(custom_permissions)
    elif role_changed:
        # Clear stale per-user overrides when role changes so permissions match the new role cleanly
        next_perms = {"granted": [], "revoked": []}
    else:
        next_perms = current["custom_permissions"]
    perms_json = json.dumps(next_perms) if (next_perms["granted"] or next_perms["revoked"]) else None

    is_self = bool(actor_user_id and current.get("supabase_user_id") == actor_user_id)
    if is_self and not next_active:
        conn.close()
        raise ValueError("You cannot deactivate your own Super Admin account.")
    if is_self and role_changed:
        conn.close()
        raise ValueError("You cannot change your own role.")
    if is_self and next_perms != current["custom_permissions"]:
        conn.close()
        raise ValueError("You cannot modify your own permissions.")

    if current["role"] == ROLE_SUPER_ADMIN and (next_role != ROLE_SUPER_ADMIN or not next_active):
        if _count_active_super_admins(cur, exclude_app_user_id=app_user_id) == 0:
            conn.close()
            raise ValueError("At least one active Super Admin must remain in the system.")

    cur.execute(
        """
        UPDATE app_users
           SET full_name = ?,
               email = ?,
               role = ?,
               role_id = ?,
               is_active = ?,
               permissions_json = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (next_name, next_email, next_role, next_role_id, 1 if next_active else 0, perms_json, app_user_id),
    )

    if role_changed:
        _log_audit(
            cur,
            action="role_changed",
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            target_app_user_id=app_user_id,
            target_email=next_email,
            old_value=current["role"],
            new_value=next_role,
            details=f"Changed role from {current.get('role_name') or current['role']} ({current['role']}) to {next_role_name} ({next_role})",
        )
    if next_active != current["is_active"]:
        _log_audit(
            cur,
            action="status_changed",
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            target_app_user_id=app_user_id,
            target_email=next_email,
            old_value="active" if current["is_active"] else "inactive",
            new_value="active" if next_active else "inactive",
            details=f"{'Activated' if next_active else 'Deactivated'} user {next_email}",
        )
    if next_perms != current["custom_permissions"]:
        _log_audit(
            cur,
            action="permissions_changed",
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            target_app_user_id=app_user_id,
            target_email=next_email,
            old_value=json.dumps(current["custom_permissions"]),
            new_value=json.dumps(next_perms),
            details=f"Updated permission overrides for {next_email}",
        )
    if next_name != current["full_name"] or next_email != current["email"]:
        _log_audit(
            cur,
            action="user_updated",
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            target_app_user_id=app_user_id,
            target_email=next_email,
            old_value=json.dumps({"full_name": current["full_name"], "email": current["email"]}),
            new_value=json.dumps({"full_name": next_name, "email": next_email}),
            details=f"Updated profile details for {next_email}",
        )

    conn.commit()
    conn.close()
    return get_app_user_by_id(app_user_id)


def list_role_audit_logs(limit: int = 100) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    rows = conn.execute(
        "SELECT * FROM role_audit_logs ORDER BY id DESC LIMIT ?",
        (max(1, min(limit, 500)),),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


# ----------------------------------------------------------------------------
# Phase 12A: User Role Master CRUD, Governance & Audit Logging
# ----------------------------------------------------------------------------

def _log_role_master_audit(
    cur: sqlite3.Cursor,
    *,
    action: str,
    role_id: int,
    role_key: str,
    role_name: str,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
    old_value: Any = None,
    new_value: Any = None,
    details: str = "",
) -> None:
    old_str = json.dumps(old_value, ensure_ascii=False) if isinstance(old_value, (dict, list)) else (str(old_value) if old_value is not None else None)
    new_str = json.dumps(new_value, ensure_ascii=False) if isinstance(new_value, (dict, list)) else (str(new_value) if new_value is not None else None)
    cur.execute(
        """
        INSERT INTO role_audit_logs (
            actor_user_id, actor_email, target_app_user_id, target_email,
            action, old_value, new_value, details
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
        """,
        (
            actor_user_id,
            actor_email,
            f"{role_name} ({role_key})",
            action,
            old_str,
            new_str,
            details,
        ),
    )
    _safe_log_audit_tx(
        cur,
        action=action,
        category="Role Management",
        entity_type="role_master",
        entity_id=role_id,
        actor_user_id=actor_user_id or "system",
        actor_name=actor_email or actor_user_id or "System",
        previous_value=old_value,
        new_value=new_value,
        reason=details,
        source="User",
    )


def _format_role_master_row(
    cur: sqlite3.Cursor,
    row: sqlite3.Row,
    *,
    include_users: bool = False,
) -> Dict[str, Any]:
    item = dict(row)
    rid = int(item["id"])
    rk = (item.get("role_key") or "").strip().lower()
    perm_rows = cur.execute(
        "SELECT permission_id FROM role_permissions WHERE role_id = ?",
        (rid,),
    ).fetchall()
    perms = _order_permissions([r["permission_id"] for r in perm_rows])
    assigned_rows = cur.execute(
        """
        SELECT id, email, full_name, is_active, created_at, last_login_at
          FROM app_users
         WHERE role_id = ? OR (role_id IS NULL AND LOWER(role) = LOWER(?))
         ORDER BY id ASC
        """,
        (rid, rk),
    ).fetchall()
    assigned_count = len(assigned_rows)
    active_assigned_count = sum(1 for u in assigned_rows if bool(u["is_active"]))

    item["is_system"] = bool(item.get("is_system", 0))
    item["is_active"] = bool(item.get("is_active", 1))
    item["permissions"] = perms
    item["permission_count"] = len(perms)
    item["assigned_user_count"] = assigned_count
    item["active_user_count"] = active_assigned_count
    if include_users:
        item["assigned_users"] = [
            {
                "id": u["id"],
                "email": u["email"],
                "full_name": u["full_name"],
                "is_active": bool(u["is_active"]),
                "created_at": u["created_at"],
                "last_login_at": u["last_login_at"],
            }
            for u in assigned_rows
        ]
    return item


def list_role_masters(
    *,
    search: Optional[str] = None,
    status: Optional[str] = None,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cur = conn.cursor()
    rows = cur.execute(
        "SELECT * FROM role_masters ORDER BY is_system DESC, id ASC"
    ).fetchall()
    items = [_format_role_master_row(cur, r, include_users=False) for r in rows]
    conn.close()

    if status == "active":
        items = [r for r in items if r["is_active"]]
    elif status == "inactive":
        items = [r for r in items if not r["is_active"]]

    if search and search.strip():
        q = search.strip().lower()
        items = [
            r
            for r in items
            if q in (r.get("role_name") or "").lower()
            or q in (r.get("role_key") or "").lower()
            or q in (r.get("description") or "").lower()
            or any(q in p.lower() for p in r.get("permissions", []))
        ]
    return items


def get_role_master_by_id(role_id: int) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cur = conn.cursor()
    row = cur.execute("SELECT * FROM role_masters WHERE id = ?", (role_id,)).fetchone()
    if row is None:
        conn.close()
        return None
    item = _format_role_master_row(cur, row, include_users=True)
    conn.close()
    return item


def get_role_master_by_key(role_key: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cur = conn.cursor()
    row = cur.execute(
        "SELECT * FROM role_masters WHERE LOWER(role_key) = LOWER(?)",
        ((role_key or "").strip(),),
    ).fetchone()
    if row is None:
        conn.close()
        return None
    item = _format_role_master_row(cur, row, include_users=False)
    conn.close()
    return item


def get_dynamic_role_catalog() -> Dict[str, Any]:
    """Return active Role Master roles + all existing permission definitions."""
    active_roles = list_role_masters(status="active")
    return {
        "roles": [
            {
                "id": r["role_key"],
                "role_id": r["id"],
                "role_key": r["role_key"],
                "label": r["role_name"],
                "role_name": r["role_name"],
                "description": r["description"],
                "is_system": r["is_system"],
                "is_active": r["is_active"],
                "assigned_user_count": r["assigned_user_count"],
                "permissions": list(r["permissions"]),
                "default_permissions": list(r["permissions"]),
            }
            for r in active_roles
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


def _generate_unique_role_key(cur: sqlite3.Cursor, base_name: str, explicit_key: Optional[str] = None) -> str:
    if explicit_key is not None and explicit_key.strip():
        candidate = normalize_role_key(explicit_key)
        exists = cur.execute(
            "SELECT id FROM role_masters WHERE LOWER(role_key) = LOWER(?)",
            (candidate,),
        ).fetchone()
        if exists is not None:
            raise ValueError(f"Role key '{candidate}' already exists.")
        return candidate

    seed = normalize_role_key(base_name)
    candidate = seed
    suffix = 2
    while cur.execute("SELECT id FROM role_masters WHERE LOWER(role_key) = LOWER(?)", (candidate,)).fetchone() is not None:
        candidate = f"{seed}_{suffix}"
        suffix += 1
    return candidate


def create_role_master(
    *,
    role_name: str,
    description: str = "",
    permissions: List[str],
    is_active: bool = True,
    role_key: Optional[str] = None,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> Dict[str, Any]:
    cleaned_name = (role_name or "").strip()
    if len(cleaned_name) < 2 or len(cleaned_name) > 80:
        raise ValueError("Role name must be between 2 and 80 characters.")
    cleaned_desc = (description or "").strip()[:500]
    ordered_perms = validate_permission_ids(permissions, require_non_empty=True)

    conn = get_db_connection()
    cur = conn.cursor()
    dup_name = cur.execute(
        "SELECT id FROM role_masters WHERE LOWER(TRIM(role_name)) = LOWER(TRIM(?))",
        (cleaned_name,),
    ).fetchone()
    if dup_name is not None:
        conn.close()
        raise ValueError(f"A role named '{cleaned_name}' already exists.")

    final_key = _generate_unique_role_key(cur, cleaned_name, role_key)
    cur.execute(
        """
        INSERT INTO role_masters (
            role_key, role_name, description, is_system, is_active, created_by, updated_by
        ) VALUES (?, ?, ?, 0, ?, ?, ?)
        """,
        (
            final_key,
            cleaned_name,
            cleaned_desc,
            1 if is_active else 0,
            actor_user_id or "super_admin",
            actor_user_id or "super_admin",
        ),
    )
    new_id = cur.lastrowid
    for pid in ordered_perms:
        cur.execute(
            "INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
            (new_id, pid),
        )

    _log_role_master_audit(
        cur,
        action="role_master_created",
        role_id=new_id,
        role_key=final_key,
        role_name=cleaned_name,
        actor_user_id=actor_user_id,
        actor_email=actor_email,
        new_value={
            "role_key": final_key,
            "role_name": cleaned_name,
            "description": cleaned_desc,
            "is_active": bool(is_active),
            "permissions": ordered_perms,
        },
        details=f"Created role '{cleaned_name}' ({final_key}) with {len(ordered_perms)} permission(s)",
    )
    conn.commit()
    conn.close()
    return get_role_master_by_id(new_id) or {}


def _reassign_role_users_tx(
    cur: sqlite3.Cursor,
    *,
    source_role_id: int,
    source_role_key: str,
    source_role_name: str,
    target_role_id: int,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> int:
    if int(target_role_id) == int(source_role_id):
        raise ValueError("Reassignment target role must be different from the role being deactivated.")
    target = cur.execute("SELECT * FROM role_masters WHERE id = ?", (int(target_role_id),)).fetchone()
    if target is None:
        raise ValueError(f"Reassignment target role ID {target_role_id} was not found.")
    if not bool(target["is_active"]):
        raise ValueError(f"Reassignment target role '{target['role_name']}' is inactive. Choose an active role.")

    users = cur.execute(
        """
        SELECT id, email, full_name, role
          FROM app_users
         WHERE role_id = ? OR (role_id IS NULL AND LOWER(role) = LOWER(?))
        """,
        (source_role_id, source_role_key),
    ).fetchall()
    if not users:
        return 0

    for u in users:
        cur.execute(
            """
            UPDATE app_users
               SET role = ?,
                   role_id = ?,
                   permissions_json = NULL,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (target["role_key"], target["id"], u["id"]),
        )
        _log_audit(
            cur,
            action="role_changed",
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            target_app_user_id=u["id"],
            target_email=u["email"],
            old_value=source_role_key,
            new_value=target["role_key"],
            details=(
                f"Reassigned user {u['email']} from {source_role_name} ({source_role_key}) "
                f"to {target['role_name']} ({target['role_key']}) prior to role deactivation"
            ),
        )

    _log_role_master_audit(
        cur,
        action="role_master_users_reassigned",
        role_id=source_role_id,
        role_key=source_role_key,
        role_name=source_role_name,
        actor_user_id=actor_user_id,
        actor_email=actor_email,
        old_value={"role_id": source_role_id, "role_key": source_role_key},
        new_value={"role_id": int(target["id"]), "role_key": target["role_key"], "reassigned_count": len(users)},
        details=f"Reassigned {len(users)} user(s) from '{source_role_name}' to '{target['role_name']}'",
    )
    return len(users)


def update_role_master(
    role_id: int,
    *,
    role_name: Optional[str] = None,
    description: Optional[str] = None,
    permissions: Optional[List[str]] = None,
    is_active: Optional[bool] = None,
    reassign_to_role_id: Optional[int] = None,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    current = get_role_master_by_id(role_id)
    if not current:
        return None

    next_name = (role_name.strip() if role_name is not None else current["role_name"])
    if len(next_name) < 2 or len(next_name) > 80:
        raise ValueError("Role name must be between 2 and 80 characters.")
    next_desc = (description.strip()[:500] if description is not None else current["description"])
    next_perms = (
        validate_permission_ids(permissions, require_non_empty=True)
        if permissions is not None
        else list(current["permissions"])
    )
    next_active = bool(is_active) if is_active is not None else current["is_active"]

    if current["role_key"] == ROLE_SUPER_ADMIN:
        if not next_active:
            raise ValueError("The Super Admin role cannot be deactivated.")
        if "manage_users" not in next_perms or "manage_permissions" not in next_perms:
            raise ValueError("Super Admin must retain 'manage_users' and 'manage_permissions'.")

    conn = get_db_connection()
    cur = conn.cursor()

    dup_name = cur.execute(
        "SELECT id FROM role_masters WHERE LOWER(TRIM(role_name)) = LOWER(TRIM(?)) AND id != ?",
        (next_name, role_id),
    ).fetchone()
    if dup_name is not None:
        conn.close()
        raise ValueError(f"Another role named '{next_name}' already exists.")

    if current["is_active"] and not next_active:
        assigned_count = cur.execute(
            "SELECT COUNT(*) FROM app_users WHERE role_id = ? OR (role_id IS NULL AND LOWER(role) = LOWER(?))",
            (role_id, current["role_key"]),
        ).fetchone()[0]
        if assigned_count > 0:
            if reassign_to_role_id is None:
                conn.close()
                raise RoleAssignedError(
                    f"Cannot deactivate '{current['role_name']}' because {assigned_count} user(s) are currently assigned to it. Reassign those users to an active role first.",
                    assigned_user_count=int(assigned_count),
                )
            _reassign_role_users_tx(
                cur,
                source_role_id=role_id,
                source_role_key=current["role_key"],
                source_role_name=current["role_name"],
                target_role_id=reassign_to_role_id,
                actor_user_id=actor_user_id,
                actor_email=actor_email,
            )

    cur.execute(
        """
        UPDATE role_masters
           SET role_name = ?,
               description = ?,
               is_active = ?,
               updated_by = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (next_name, next_desc, 1 if next_active else 0, actor_user_id or "super_admin", role_id),
    )

    if next_perms != current["permissions"]:
        cur.execute("DELETE FROM role_permissions WHERE role_id = ?", (role_id,))
        for pid in next_perms:
            cur.execute(
                "INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
                (role_id, pid),
            )

    if (
        next_name != current["role_name"]
        or next_desc != current["description"]
        or next_perms != current["permissions"]
    ):
        _log_role_master_audit(
            cur,
            action="role_master_updated",
            role_id=role_id,
            role_key=current["role_key"],
            role_name=next_name,
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            old_value={
                "role_name": current["role_name"],
                "description": current["description"],
                "permissions": current["permissions"],
            },
            new_value={
                "role_name": next_name,
                "description": next_desc,
                "permissions": next_perms,
            },
            details=f"Updated role '{next_name}' ({current['role_key']})",
        )

    if next_active != current["is_active"]:
        action = "role_master_activated" if next_active else "role_master_deactivated"
        _log_role_master_audit(
            cur,
            action=action,
            role_id=role_id,
            role_key=current["role_key"],
            role_name=next_name,
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            old_value="active" if current["is_active"] else "inactive",
            new_value="active" if next_active else "inactive",
            details=f"{'Activated' if next_active else 'Deactivated'} role '{next_name}' ({current['role_key']})",
        )

    conn.commit()
    conn.close()
    return get_role_master_by_id(role_id)


def duplicate_role_master(
    source_role_id: int,
    *,
    role_name: Optional[str] = None,
    description: Optional[str] = None,
    is_active: bool = True,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    source = get_role_master_by_id(source_role_id)
    if not source:
        return None

    conn = get_db_connection()
    cur = conn.cursor()

    if role_name and role_name.strip():
        candidate_name = role_name.strip()
    else:
        base_copy = f"{source['role_name']} (Copy)"
        candidate_name = base_copy
        idx = 2
        while cur.execute(
            "SELECT id FROM role_masters WHERE LOWER(TRIM(role_name)) = LOWER(TRIM(?))",
            (candidate_name,),
        ).fetchone() is not None:
            candidate_name = f"{source['role_name']} (Copy {idx})"
            idx += 1

    if cur.execute(
        "SELECT id FROM role_masters WHERE LOWER(TRIM(role_name)) = LOWER(TRIM(?))",
        (candidate_name,),
    ).fetchone() is not None:
        conn.close()
        raise ValueError(f"A role named '{candidate_name}' already exists.")

    final_key = _generate_unique_role_key(cur, candidate_name)
    final_desc = (description.strip()[:500] if description is not None else source["description"])
    perms = list(source["permissions"]) or list(ROLE_PERMISSIONS.get(source["role_key"], []))

    cur.execute(
        """
        INSERT INTO role_masters (
            role_key, role_name, description, is_system, is_active, created_by, updated_by
        ) VALUES (?, ?, ?, 0, ?, ?, ?)
        """,
        (
            final_key,
            candidate_name,
            final_desc,
            1 if is_active else 0,
            actor_user_id or "super_admin",
            actor_user_id or "super_admin",
        ),
    )
    new_id = cur.lastrowid
    for pid in perms:
        cur.execute(
            "INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
            (new_id, pid),
        )

    _log_role_master_audit(
        cur,
        action="role_master_duplicated",
        role_id=new_id,
        role_key=final_key,
        role_name=candidate_name,
        actor_user_id=actor_user_id,
        actor_email=actor_email,
        old_value={"source_role_id": source["id"], "source_role_key": source["role_key"], "source_role_name": source["role_name"]},
        new_value={"role_id": new_id, "role_key": final_key, "role_name": candidate_name, "permissions": perms},
        details=f"Duplicated role '{source['role_name']}' into '{candidate_name}' ({final_key})",
    )
    conn.commit()
    conn.close()
    return get_role_master_by_id(new_id)


def set_role_master_status(
    role_id: int,
    *,
    is_active: bool,
    reassign_to_role_id: Optional[int] = None,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    return update_role_master(
        role_id,
        is_active=bool(is_active),
        reassign_to_role_id=reassign_to_role_id,
        actor_user_id=actor_user_id,
        actor_email=actor_email,
    )


def delete_role_master(
    role_id: int,
    *,
    reassign_to_role_id: Optional[int] = None,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
) -> Optional[bool]:
    current = get_role_master_by_id(role_id)
    if not current:
        return None
    if current["is_system"]:
        raise ValueError(f"Built-in system role '{current['role_name']}' cannot be deleted.")

    conn = get_db_connection()
    cur = conn.cursor()
    assigned_count = cur.execute(
        "SELECT COUNT(*) FROM app_users WHERE role_id = ? OR (role_id IS NULL AND LOWER(role) = LOWER(?))",
        (role_id, current["role_key"]),
    ).fetchone()[0]
    if assigned_count > 0:
        if reassign_to_role_id is None:
            conn.close()
            raise RoleAssignedError(
                f"Cannot delete '{current['role_name']}' because {assigned_count} user(s) are assigned to it. Reassign those users first.",
                assigned_user_count=int(assigned_count),
            )
        _reassign_role_users_tx(
            cur,
            source_role_id=role_id,
            source_role_key=current["role_key"],
            source_role_name=current["role_name"],
            target_role_id=reassign_to_role_id,
            actor_user_id=actor_user_id,
            actor_email=actor_email,
        )

    cur.execute("DELETE FROM role_permissions WHERE role_id = ?", (role_id,))
    cur.execute("DELETE FROM role_masters WHERE id = ?", (role_id,))
    _log_role_master_audit(
        cur,
        action="role_master_deleted",
        role_id=role_id,
        role_key=current["role_key"],
        role_name=current["role_name"],
        actor_user_id=actor_user_id,
        actor_email=actor_email,
        old_value={"role_key": current["role_key"], "role_name": current["role_name"], "permissions": current["permissions"]},
        new_value=None,
        details=f"Deleted custom role '{current['role_name']}' ({current['role_key']})",
    )
    conn.commit()
    conn.close()
    return True


def bootstrap_super_admin(
    *,
    email: Optional[str] = None,
    supabase_user_id: Optional[str] = None,
    full_name: str = "Super Admin",
) -> Dict[str, Any]:
    """Explicit admin bootstrap: creates or promotes a single verified user to super_admin."""
    cleaned_email = (email or "").strip().lower()
    cleaned_uid = (supabase_user_id or "").strip() or None
    if not cleaned_email and not cleaned_uid:
        raise ValueError("Provide either email or supabase_user_id.")

    conn = get_db_connection()
    cur = conn.cursor()
    row = None
    if cleaned_uid:
        row = cur.execute("SELECT * FROM app_users WHERE supabase_user_id = ?", (cleaned_uid,)).fetchone()
    if row is None and cleaned_email:
        row = cur.execute("SELECT * FROM app_users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?))", (cleaned_email,)).fetchone()

    rm_super = cur.execute(
        "SELECT id FROM role_masters WHERE LOWER(role_key) = LOWER(?)",
        (ROLE_SUPER_ADMIN,),
    ).fetchone()
    super_role_id = int(rm_super["id"]) if rm_super else None

    if row is None:
        effective_email = cleaned_email or f"{cleaned_uid}@admin.proofhire.local"
        cur.execute(
            """
            INSERT INTO app_users (supabase_user_id, email, full_name, role, role_id, is_active, created_by)
            VALUES (?, ?, ?, ?, ?, 1, 'bootstrap_cli')
            """,
            (cleaned_uid, effective_email, full_name.strip() or "Super Admin", ROLE_SUPER_ADMIN, super_role_id),
        )
        new_id = cur.lastrowid
        _log_audit(
            cur,
            action="super_admin_bootstrapped",
            actor_user_id="cli",
            actor_email="cli",
            target_app_user_id=new_id,
            target_email=effective_email,
            old_value=None,
            new_value=ROLE_SUPER_ADMIN,
            details="Bootstrapped new Super Admin account via CLI",
        )
        conn.commit()
        conn.close()
        return get_app_user_by_id(new_id) or {}

    cur.execute(
        """
        UPDATE app_users
           SET role = ?,
               role_id = COALESCE(?, role_id),
               is_active = 1,
               supabase_user_id = COALESCE(?, supabase_user_id),
               full_name = CASE WHEN TRIM(full_name) = '' THEN ? ELSE full_name END,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (ROLE_SUPER_ADMIN, super_role_id, cleaned_uid, full_name.strip() or "Super Admin", row["id"]),
    )
    _log_audit(
        cur,
        action="super_admin_bootstrapped",
        actor_user_id="cli",
        actor_email="cli",
        target_app_user_id=row["id"],
        target_email=row["email"],
        old_value=row["role"],
        new_value=ROLE_SUPER_ADMIN,
        details="Promoted user to Super Admin via bootstrap CLI",
    )
    conn.commit()
    conn.close()
    return get_app_user_by_id(row["id"]) or {}


# ----------------------------------------------------------------------------
# Interviewer Assignments (Part 1 Scoped Access)
# ----------------------------------------------------------------------------

def assign_interviewer_to_candidate(
    candidate_id: int,
    interviewer_user_id: str,
    assigned_by: str,
    notes: str = "",
) -> Dict[str, Any]:
    uid = _require_user_id(interviewer_user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO interview_assignments (candidate_id, interviewer_user_id, assigned_by, notes)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(candidate_id, interviewer_user_id) DO UPDATE SET
            assigned_by = excluded.assigned_by,
            notes = excluded.notes
        """,
        (candidate_id, uid, assigned_by, notes.strip()),
    )
    conn.commit()
    row = cur.execute(
        """
        SELECT ia.*, u.full_name AS interviewer_name, u.email AS interviewer_email
          FROM interview_assignments ia
          LEFT JOIN app_users u ON u.supabase_user_id = ia.interviewer_user_id
         WHERE ia.candidate_id = ? AND ia.interviewer_user_id = ?
        """,
        (candidate_id, uid),
    ).fetchone()
    conn.close()
    return dict(row) if row else {}


def unassign_interviewer_from_candidate(candidate_id: int, interviewer_user_id: str) -> bool:
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        "DELETE FROM interview_assignments WHERE candidate_id = ? AND interviewer_user_id = ?",
        (candidate_id, interviewer_user_id),
    )
    deleted = cur.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


def list_candidate_assignments(candidate_id: int) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    rows = conn.execute(
        """
        SELECT ia.*, u.full_name AS interviewer_name, u.email AS interviewer_email, u.role AS interviewer_role
          FROM interview_assignments ia
          LEFT JOIN app_users u ON u.supabase_user_id = ia.interviewer_user_id
         WHERE ia.candidate_id = ?
         ORDER BY ia.id DESC
        """,
        (candidate_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def is_candidate_assigned_to_interviewer(candidate_id: int, interviewer_user_id: str) -> bool:
    conn = get_db_connection()
    row = conn.execute(
        """
        SELECT 1
          FROM interview_assignments
         WHERE candidate_id = ? AND interviewer_user_id = ?
        UNION ALL
        SELECT 1
          FROM interview_round_interviewers
         WHERE candidate_id = ? AND interviewer_user_id = ?
         LIMIT 1
        """,
        (candidate_id, interviewer_user_id, candidate_id, interviewer_user_id),
    ).fetchone()
    conn.close()
    return row is not None


def is_candidate_assigned_to_approver(candidate_id: int, approver_user_id: str) -> bool:
    conn = get_db_connection()
    row = conn.execute(
        """
        SELECT 1
          FROM approval_assignments
         WHERE candidate_id = ? AND approver_user_id = ?
        UNION ALL
        SELECT 1
          FROM final_hiring_approvals
         WHERE candidate_id = ? AND approver_user_id = ?
        UNION ALL
        SELECT 1
          FROM final_review_assignments
         WHERE candidate_id = ? AND assignee_user_id = ?
         LIMIT 1
        """,
        (candidate_id, approver_user_id, candidate_id, approver_user_id, candidate_id, approver_user_id),
    ).fetchone()
    conn.close()
    return row is not None


def is_candidate_assigned_to_final_review(candidate_id: int, user_id: str) -> bool:
    conn = get_db_connection()
    row = conn.execute(
        """
        SELECT 1
          FROM final_hiring_approvals
         WHERE candidate_id = ? AND approver_user_id = ?
        UNION ALL
        SELECT 1
          FROM final_review_assignments
         WHERE candidate_id = ? AND assignee_user_id = ?
         LIMIT 1
        """,
        (candidate_id, user_id, candidate_id, user_id),
    ).fetchone()
    conn.close()
    return row is not None


# ----------------------------------------------------------------------------
# Job Masters (Reusable Job Templates)
# ----------------------------------------------------------------------------

def _require_user_id(user_id: str) -> str:
    uid = (user_id or "").strip()
    if not uid:
        raise ValueError("Authenticated user_id is required.")
    return uid


def _decode_str_list(raw: Any) -> List[str]:
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x).strip() for x in parsed if str(x).strip()]
    except (TypeError, ValueError):
        pass
    return [line.strip() for line in str(raw).splitlines() if line.strip()]


def _encode_str_list(items: Any) -> str:
    return json.dumps(_decode_str_list(items), ensure_ascii=False)


def _row_to_job_master(row: Optional[sqlite3.Row]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    data = dict(row)
    for field in (
        "key_responsibilities",
        "required_skills",
        "preferred_skills",
        "required_qualifications",
        "preferred_qualifications",
    ):
        data[field] = _decode_str_list(data.get(field))
    data["status"] = (data.get("status") or "active").lower()
    data["usage_count"] = int(data.get("usage_count") or 0)
    return data


_JOB_MASTER_SELECT = """
    SELECT jm.*,
           (
               SELECT COUNT(DISTINCT c.id)
                 FROM candidates c
                 LEFT JOIN jobs j ON c.job_id = j.id AND j.user_id IS NOT NULL
                WHERE c.user_id IS NOT NULL
                  AND (c.job_master_id = jm.id OR j.job_master_id = jm.id)
           ) AS usage_count
      FROM job_masters jm
"""


def list_job_masters(
    user_id: Optional[str] = None,
    search: Optional[str] = None,
    status: Optional[str] = None,
    workspace_wide: bool = True,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    if workspace_wide:
        rows = conn.execute(
            f"{_JOB_MASTER_SELECT} WHERE jm.user_id IS NOT NULL ORDER BY jm.updated_at DESC, jm.id DESC"
        ).fetchall()
    else:
        uid = _require_user_id(user_id or "")
        rows = conn.execute(
            f"{_JOB_MASTER_SELECT} WHERE jm.user_id = ? ORDER BY jm.updated_at DESC, jm.id DESC",
            (uid,),
        ).fetchall()
    conn.close()
    items = [_row_to_job_master(r) for r in rows]
    if status and status.lower() in ("active", "inactive"):
        target = status.lower()
        items = [j for j in items if j["status"] == target]
    if search and search.strip():
        q = search.strip().lower()
        items = [
            j
            for j in items
            if q in (j.get("job_title") or "").lower()
            or q in (j.get("department") or "").lower()
            or any(q in s.lower() for s in j.get("required_skills", []))
            or any(q in s.lower() for s in j.get("preferred_skills", []))
        ]
    return items


def search_job_masters(
    user_id: Optional[str] = None,
    query: str = "",
    include_inactive: bool = False,
    workspace_wide: bool = True,
) -> List[Dict[str, Any]]:
    items = list_job_masters(
        user_id=user_id,
        search=query,
        status=None if include_inactive else "active",
        workspace_wide=workspace_wide,
    )
    if query and query.strip():
        q = query.strip().lower()
        items.sort(key=lambda j: (0 if (j.get("job_title") or "").lower().startswith(q) else 1, j.get("job_title") or ""))
    return items


def get_job_master_by_id(
    job_master_id: int,
    user_id: Optional[str] = None,
    workspace_wide: bool = True,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    if workspace_wide:
        row = conn.execute(
            f"{_JOB_MASTER_SELECT} WHERE jm.id = ? AND jm.user_id IS NOT NULL",
            (job_master_id,),
        ).fetchone()
    else:
        uid = _require_user_id(user_id or "")
        row = conn.execute(
            f"{_JOB_MASTER_SELECT} WHERE jm.id = ? AND jm.user_id = ?",
            (job_master_id, uid),
        ).fetchone()
    conn.close()
    return _row_to_job_master(row)


def get_job_master_by_title(
    job_title: str,
    user_id: Optional[str] = None,
    workspace_wide: bool = True,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    if workspace_wide:
        row = conn.execute(
            f"{_JOB_MASTER_SELECT} WHERE LOWER(TRIM(jm.job_title)) = LOWER(TRIM(?)) AND jm.user_id IS NOT NULL",
            (job_title,),
        ).fetchone()
    else:
        uid = _require_user_id(user_id or "")
        row = conn.execute(
            f"{_JOB_MASTER_SELECT} WHERE LOWER(TRIM(jm.job_title)) = LOWER(TRIM(?)) AND jm.user_id = ?",
            (job_title, uid),
        ).fetchone()
    conn.close()
    return _row_to_job_master(row)


def create_job_master(payload: Dict[str, Any], user_id: str) -> Dict[str, Any]:
    uid = _require_user_id(user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO job_masters (
            user_id, job_title, department, employment_type, location,
            min_experience, max_experience,
            job_overview, job_description, key_responsibilities,
            required_skills, preferred_skills, required_qualifications,
            preferred_qualifications, additional_requirements, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            uid,
            payload["job_title"].strip(),
            (payload.get("department") or "").strip(),
            (payload.get("employment_type") or "").strip(),
            (payload.get("location") or "").strip(),
            payload.get("min_experience"),
            payload.get("max_experience"),
            (payload.get("job_overview") or "").strip(),
            (payload.get("job_description") or "").strip(),
            _encode_str_list(payload.get("key_responsibilities")),
            _encode_str_list(payload.get("required_skills")),
            _encode_str_list(payload.get("preferred_skills")),
            _encode_str_list(payload.get("required_qualifications")),
            _encode_str_list(payload.get("preferred_qualifications")),
            (payload.get("additional_requirements") or "").strip(),
            (payload.get("status") or "active").lower(),
        ),
    )
    new_id = cur.lastrowid
    _safe_log_audit_tx(
        cur,
        category="Job Management",
        action="job_created",
        entity_type="job_master",
        entity_id=new_id,
        actor_user_id=uid,
        reason=f"Created job master '{payload['job_title'].strip()}'",
        job_master_id=new_id,
        new_value={
            "job_title": payload["job_title"].strip(),
            "department": (payload.get("department") or "").strip(),
            "status": (payload.get("status") or "active").lower(),
        },
    )
    conn.commit()
    conn.close()
    return get_job_master_by_id(new_id, workspace_wide=True) or {}


def update_job_master(
    job_master_id: int,
    payload: Dict[str, Any],
    user_id: Optional[str] = None,
    workspace_wide: bool = True,
) -> Optional[Dict[str, Any]]:
    if not get_job_master_by_id(job_master_id, user_id=user_id, workspace_wide=workspace_wide):
        return None
    conn = get_db_connection()
    where = "WHERE id = ? AND user_id IS NOT NULL" if workspace_wide else "WHERE id = ? AND user_id = ?"
    params = [
        payload["job_title"].strip(),
        (payload.get("department") or "").strip(),
        (payload.get("employment_type") or "").strip(),
        (payload.get("location") or "").strip(),
        payload.get("min_experience"),
        payload.get("max_experience"),
        (payload.get("job_overview") or "").strip(),
        (payload.get("job_description") or "").strip(),
        _encode_str_list(payload.get("key_responsibilities")),
        _encode_str_list(payload.get("required_skills")),
        _encode_str_list(payload.get("preferred_skills")),
        _encode_str_list(payload.get("required_qualifications")),
        _encode_str_list(payload.get("preferred_qualifications")),
        (payload.get("additional_requirements") or "").strip(),
        (payload.get("status") or "active").lower(),
        job_master_id,
    ]
    if not workspace_wide:
        params.append(_require_user_id(user_id or ""))

    cur = conn.cursor()
    cur.execute(
        f"""
        UPDATE job_masters
           SET job_title = ?,
               department = ?,
               employment_type = ?,
               location = ?,
               min_experience = ?,
               max_experience = ?,
               job_overview = ?,
               job_description = ?,
               key_responsibilities = ?,
               required_skills = ?,
               preferred_skills = ?,
               required_qualifications = ?,
               preferred_qualifications = ?,
               additional_requirements = ?,
               status = ?,
               updated_at = CURRENT_TIMESTAMP
         {where}
        """,
        tuple(params),
    )
    _safe_log_audit_tx(
        cur,
        category="Job Management",
        action="job_updated",
        entity_type="job_master",
        entity_id=job_master_id,
        actor_user_id=user_id or "system",
        reason=f"Updated job master '{payload['job_title'].strip()}'",
        job_master_id=job_master_id,
        new_value={
            "job_title": payload["job_title"].strip(),
            "department": (payload.get("department") or "").strip(),
            "status": (payload.get("status") or "active").lower(),
        },
    )
    conn.commit()
    conn.close()
    return get_job_master_by_id(job_master_id, user_id=user_id, workspace_wide=workspace_wide)


def delete_or_deactivate_job_master(
    job_master_id: int,
    user_id: Optional[str] = None,
    workspace_wide: bool = True,
) -> Optional[Dict[str, Any]]:
    existing = get_job_master_by_id(job_master_id, user_id=user_id, workspace_wide=workspace_wide)
    if not existing:
        return None
    conn = get_db_connection()
    linked_count = conn.execute(
        """
        SELECT COUNT(DISTINCT c.id)
          FROM candidates c
          LEFT JOIN jobs j ON c.job_id = j.id AND j.user_id IS NOT NULL
         WHERE c.user_id IS NOT NULL
           AND (c.job_master_id = ? OR j.job_master_id = ?)
        """,
        (job_master_id, job_master_id),
    ).fetchone()[0]

    where = "WHERE id = ? AND user_id IS NOT NULL" if workspace_wide else "WHERE id = ? AND user_id = ?"
    params = (job_master_id,) if workspace_wide else (job_master_id, _require_user_id(user_id or ""))

    cur = conn.cursor()
    if linked_count > 0:
        cur.execute(
            f"UPDATE job_masters SET status = 'inactive', updated_at = CURRENT_TIMESTAMP {where}",
            params,
        )
        _safe_log_audit_tx(
            cur,
            category="Job Management",
            action="job_deactivated",
            entity_type="job_master",
            entity_id=job_master_id,
            actor_user_id=user_id or "system",
            reason=f"Deactivated job master '{existing.get('job_title')}' ({linked_count} linked candidates)",
            job_master_id=job_master_id,
            new_value={"status": "inactive", "linked_count": int(linked_count)},
        )
        conn.commit()
        conn.close()
        return {
            "action": "deactivated",
            "linked_count": int(linked_count),
            "job": get_job_master_by_id(job_master_id, user_id=user_id, workspace_wide=workspace_wide),
        }

    if workspace_wide:
        cur.execute("UPDATE jobs SET job_master_id = NULL WHERE job_master_id = ? AND user_id IS NOT NULL", (job_master_id,))
    else:
        cur.execute("UPDATE jobs SET job_master_id = NULL WHERE job_master_id = ? AND user_id = ?", params)
    cur.execute(f"DELETE FROM job_masters {where}", params)
    _safe_log_audit_tx(
        cur,
        category="Job Management",
        action="job_deleted",
        entity_type="job_master",
        entity_id=job_master_id,
        actor_user_id=user_id or "system",
        reason=f"Deleted job master '{existing.get('job_title')}'",
        job_master_id=job_master_id,
    )
    conn.commit()
    conn.close()
    return {"action": "deleted", "linked_count": 0, "id": job_master_id}


# ----------------------------------------------------------------------------
# Jobs (Screening Snapshots)
# ----------------------------------------------------------------------------

def get_or_create_job(
    title: str,
    description: str,
    user_id: str,
    job_master_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Reuse an identical workspace job description snapshot instead of creating duplicates."""
    uid = _require_user_id(user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        SELECT * FROM jobs
         WHERE user_id IS NOT NULL
           AND title = ?
           AND description = ?
           AND COALESCE(job_master_id, 0) = COALESCE(?, 0)
         ORDER BY id DESC LIMIT 1
        """,
        (title, description, job_master_id),
    )
    row = cur.fetchone()
    if row is None:
        cur.execute(
            "INSERT INTO jobs (user_id, title, description, job_master_id) VALUES (?, ?, ?, ?)",
            (uid, title, description, job_master_id),
        )
        conn.commit()
        cur.execute("SELECT * FROM jobs WHERE id = ?", (cur.lastrowid,))
        row = cur.fetchone()
    conn.close()
    return _row_to_job(row)


def _row_to_job(row: Optional[sqlite3.Row]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    data = dict(row)
    raw = data.pop("requirements_json", None)
    try:
        data["requirements"] = json.loads(raw) if raw else None
    except (TypeError, ValueError):
        data["requirements"] = None
    return data


def save_job_requirements(job_id: int, requirements: List[Dict[str, Any]], source: str, user_id: Optional[str] = None) -> None:
    """Store the requirement checklist extracted from a job description."""
    conn = get_db_connection()
    conn.execute(
        "UPDATE jobs SET requirements_json = ?, requirements_source = ? WHERE id = ? AND user_id IS NOT NULL",
        (json.dumps(requirements, ensure_ascii=False), source, job_id),
    )
    conn.commit()
    conn.close()


def get_job_by_id(job_id: int, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute("SELECT * FROM jobs WHERE id = ? AND user_id IS NOT NULL", (job_id,)).fetchone()
    conn.close()
    return _row_to_job(row)


def get_latest_job(user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute("SELECT * FROM jobs WHERE user_id IS NOT NULL ORDER BY id DESC LIMIT 1").fetchone()
    conn.close()
    return _row_to_job(row)


# ----------------------------------------------------------------------------
# Candidates (Role-Scoped: Admin/Super Admin workspace or Interviewer assigned)
# ----------------------------------------------------------------------------

def _row_to_candidate(row: sqlite3.Row) -> Dict[str, Any]:
    """Turn a DB row into a dict and decode the stored evaluation JSON."""
    data = dict(row)
    raw = data.pop("evaluation_json", None)
    try:
        data["evaluation"] = json.loads(raw) if raw else None
    except (TypeError, ValueError):
        data["evaluation"] = None
    return data


def insert_candidate(
    name: str,
    email: Optional[str],
    phone: Optional[str],
    filename: str,
    file_path: str,
    file_type: str,
    file_size: int,
    resume_text: str,
    user_id: str,
    job_id: Optional[int] = None,
) -> Dict[str, Any]:
    uid = _require_user_id(user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO candidates
            (user_id, name, email, phone, filename, file_path, file_type, file_size, resume_text, job_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (uid, name, email, phone, filename, file_path, file_type, file_size, resume_text, job_id),
    )
    candidate_id = cur.lastrowid
    _safe_trigger_workflow_email_tx(
        cur,
        event_key="application_received",
        candidate_id=candidate_id,
        actor_user_id=uid,
        actor_name="Recruiting Team",
        idempotency_key=f"email:app:{candidate_id}",
    )
    _safe_log_audit_tx(
        cur,
        action="candidate_created",
        category="Candidate Management",
        entity_type="candidate",
        entity_id=candidate_id,
        actor_user_id=uid,
        actor_name="Recruiting Team",
        candidate_id=candidate_id,
        new_value={"name": name, "filename": filename, "job_id": job_id},
        reason="Candidate created and resume uploaded.",
        source="User",
        dedup_key=f"audit:cand_created:{candidate_id}",
    )
    _safe_log_timeline_tx(
        cur,
        candidate_id=candidate_id,
        job_id=job_id,
        event_type="candidate_created",
        event_title="Candidate Created & Resume Uploaded",
        description=f"Resume '{filename}' uploaded.",
        status="Uploaded",
        actor_user_id=uid,
        actor_name="Recruiting Team",
        source="User",
        related_entity_type="candidate",
        related_entity_id=candidate_id,
        target_screen="profile",
        dedup_key=f"tl:cand_created:{candidate_id}",
    )
    conn.commit()
    row = cur.execute("SELECT * FROM candidates WHERE id = ?", (candidate_id,)).fetchone()
    conn.close()
    return _row_to_candidate(row) if row else {}


def save_candidate_evaluation(
    candidate_id: int,
    evaluation: Optional[Dict[str, Any]],
    status: str,
    model: Optional[str],
    error: Optional[str] = None,
    job_id: Optional[int] = None,
    job_master_id: Optional[int] = None,
    job_title_snapshot: Optional[str] = None,
    job_description_snapshot: Optional[str] = None,
    user_id: Optional[str] = None,
) -> None:
    """Store (or overwrite) the evaluation result and evaluated job snapshot for one candidate."""
    conn = get_db_connection()
    conn.execute(
        """
        UPDATE candidates
           SET evaluation_json          = ?,
               evaluation_status        = ?,
               evaluation_model         = ?,
               evaluation_error         = ?,
               evaluated_at             = CURRENT_TIMESTAMP,
               job_id                   = COALESCE(?, job_id),
               job_master_id            = COALESCE(?, job_master_id),
               job_title_snapshot       = COALESCE(?, job_title_snapshot),
               job_description_snapshot = COALESCE(?, job_description_snapshot)
         WHERE id = ? AND user_id IS NOT NULL
        """,
        (
            json.dumps(evaluation, ensure_ascii=False) if evaluation is not None else None,
            status,
            model,
            error,
            job_id,
            job_master_id,
            job_title_snapshot,
            job_description_snapshot,
            candidate_id,
        ),
    )
    conn.commit()
    conn.close()

    if status in ("completed", "heuristic"):
        try:
            cand = get_candidate_by_id(candidate_id)
            if cand and cand.get("user_id"):
                c2 = get_db_connection()
                _create_notifications_tx(
                    c2.cursor(),
                    event_type="screening_completed",
                    title=f"Screening Completed: {cand['name']}",
                    message=f"{cand['name']} screened for {cand.get('job_title_snapshot') or 'role'} ({status}).",
                    candidate_id=candidate_id,
                    interview_round_id=None,
                    interviewer_user_ids=[cand["user_id"]],
                    actor_user_id=cand["user_id"],
                    include_hr=True,
                    include_actor=True,
                    idempotency_key=f"screen:{candidate_id}:{status}",
                )
                c2.commit()
                c2.close()
        except Exception:
            pass


def get_all_candidates(
    user_id: Optional[str] = None,
    assigned_only_for: Optional[str] = None,
    assigned_approver_only_for: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Return workspace candidates (excluding unclaimed legacy user_id IS NULL rows).
    When `assigned_only_for` or `assigned_approver_only_for` is set, return ONLY
    candidates assigned to that interviewer or approver.
    """
    conn = get_db_connection()
    if assigned_only_for or assigned_approver_only_for:
        iv_uid = assigned_only_for or "__none__"
        ap_uid = assigned_approver_only_for or "__none__"
        rows = conn.execute(
            """
            SELECT c.id, c.name, c.email, c.phone, c.filename, c.file_type, c.file_size, c.uploaded_at,
                   c.job_id, c.job_master_id, c.job_title_snapshot, c.job_description_snapshot,
                   c.evaluation_json, c.evaluation_status, c.evaluation_model,
                   c.evaluation_error, c.evaluated_at,
                   j.title AS joined_job_title,
                   j.description AS joined_job_description,
                   j.job_master_id AS joined_job_master_id,
                   SUBSTR(c.resume_text, 1, 200) AS text_preview
              FROM candidates c
              LEFT JOIN jobs j ON c.job_id = j.id
             WHERE c.user_id IS NOT NULL
               AND (
                    (? != '__none__' AND EXISTS (
                        SELECT 1 FROM interview_assignments ia
                         WHERE ia.candidate_id = c.id AND ia.interviewer_user_id = ?
                    ))
                    OR (? != '__none__' AND EXISTS (
                        SELECT 1 FROM interview_round_interviewers iri
                         WHERE iri.candidate_id = c.id AND iri.interviewer_user_id = ?
                    ))
                    OR (? != '__none__' AND EXISTS (
                        SELECT 1 FROM approval_assignments aa
                         WHERE aa.candidate_id = c.id AND aa.approver_user_id = ?
                    ))
                    OR (? != '__none__' AND EXISTS (
                        SELECT 1 FROM final_hiring_approvals fha
                         WHERE fha.candidate_id = c.id AND fha.approver_user_id = ?
                    ))
               )
             ORDER BY c.id DESC
            """,
            (iv_uid, iv_uid, iv_uid, iv_uid, ap_uid, ap_uid, ap_uid, ap_uid),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT c.id, c.name, c.email, c.phone, c.filename, c.file_type, c.file_size, c.uploaded_at,
                   c.job_id, c.job_master_id, c.job_title_snapshot, c.job_description_snapshot,
                   c.evaluation_json, c.evaluation_status, c.evaluation_model,
                   c.evaluation_error, c.evaluated_at,
                   j.title AS joined_job_title,
                   j.description AS joined_job_description,
                   j.job_master_id AS joined_job_master_id,
                   SUBSTR(c.resume_text, 1, 200) AS text_preview
              FROM candidates c
              LEFT JOIN jobs j ON c.job_id = j.id
             WHERE c.user_id IS NOT NULL
             ORDER BY c.id DESC
            """
        ).fetchall()
    conn.close()
    return [_row_to_candidate(r) for r in rows]


def get_candidate_by_id(candidate_id: int, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute(
        """
        SELECT c.*,
               j.title AS joined_job_title,
               j.description AS joined_job_description,
               j.job_master_id AS joined_job_master_id
          FROM candidates c
          LEFT JOIN jobs j ON c.job_id = j.id
         WHERE c.id = ? AND c.user_id IS NOT NULL
        """,
        (candidate_id,),
    ).fetchone()
    conn.close()
    return _row_to_candidate(row) if row else None


def get_candidate_resume_text(candidate_id: int, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute(
        "SELECT id, name, email, filename, resume_text, uploaded_at FROM candidates WHERE id = ? AND user_id IS NOT NULL",
        (candidate_id,),
    ).fetchone()
    conn.close()
    return dict(row) if row else None


def get_candidate_file_info(candidate_id: int, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute(
        "SELECT id, filename, file_path, file_type FROM candidates WHERE id = ? AND user_id IS NOT NULL",
        (candidate_id,),
    ).fetchone()
    conn.close()
    return dict(row) if row else None


def _remove_file(file_path: Optional[str]) -> None:
    if file_path and os.path.exists(file_path):
        try:
            os.remove(file_path)
        except OSError as e:
            print(f"[Database] Notice: Could not remove file {file_path}: {e}")


def delete_candidate_by_id(candidate_id: int, user_id: Optional[str] = None) -> bool:
    conn = get_db_connection()
    cur = conn.cursor()
    row = cur.execute(
        "SELECT file_path FROM candidates WHERE id = ? AND user_id IS NOT NULL",
        (candidate_id,),
    ).fetchone()
    if not row:
        conn.close()
        return False
    cur.execute("DELETE FROM candidates WHERE id = ? AND user_id IS NOT NULL", (candidate_id,))
    _safe_log_audit_tx(
        cur,
        action="candidate_deleted",
        category="Candidate Management",
        entity_type="candidate",
        entity_id=candidate_id,
        actor_user_id=user_id or "system",
        actor_name=user_id or "HR",
        candidate_id=None,
        previous_value={"candidate_id": candidate_id},
        reason="Candidate record deleted.",
        source="User",
    )
    conn.commit()
    conn.close()
    _remove_file(row["file_path"])
    return True


def delete_all_candidates(user_id: Optional[str] = None) -> int:
    """Delete workspace candidates and screening snapshot jobs, preserving job_masters and legacy NULL rows."""
    conn = get_db_connection()
    cur = conn.cursor()
    rows = cur.execute("SELECT file_path FROM candidates WHERE user_id IS NOT NULL").fetchall()
    cur.execute("DELETE FROM candidates WHERE user_id IS NOT NULL")
    cur.execute("DELETE FROM jobs WHERE user_id IS NOT NULL")
    conn.commit()
    conn.close()
    for row in rows:
        _remove_file(row["file_path"])
    return len(rows)


# ----------------------------------------------------------------------------
# Candidate Shortlisting & History (Part 2)
# ----------------------------------------------------------------------------

SHORTLIST_STATUSES = (
    "Pending Review",
    "Shortlisted",
    "On Hold",
    "Rejected",
    "Moved to Interview",
)


def normalize_shortlist_status(status_value: Optional[str], default: str = "Shortlisted") -> str:
    raw = (status_value or "").strip()
    if not raw:
        return default
    lookup = {s.lower(): s for s in SHORTLIST_STATUSES}
    matched = lookup.get(raw.lower())
    if not matched:
        raise ValueError(
            f"Invalid shortlist status '{status_value}'. Must be one of: {', '.join(SHORTLIST_STATUSES)}."
        )
    return matched


def _row_to_shortlist(row: Optional[sqlite3.Row]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    data = dict(row)
    raw_eval = data.pop("evaluation_json", None)
    evaluation = {}
    if raw_eval:
        try:
            evaluation = json.loads(raw_eval) or {}
        except (TypeError, ValueError):
            evaluation = {}

    data["is_removed"] = bool(data.get("is_removed", 0))
    data["job_title"] = (
        data.get("job_title_snapshot")
        or data.get("joined_job_title")
        or data.get("cand_job_title_snapshot")
        or ""
    )
    data["fitScore"] = evaluation.get("fitScore", 0)
    data["fitBand"] = evaluation.get("fitBand", "Not Evaluated")
    data["experience"] = evaluation.get("experience", "Not stated")
    data["experienceYears"] = evaluation.get("experienceYears", 0)
    data["skills"] = evaluation.get("skills", []) if isinstance(evaluation.get("skills"), list) else []
    data["requirementMatches"] = (
        evaluation.get("requirementMatches", [])
        if isinstance(evaluation.get("requirementMatches"), list)
        else []
    )
    data["topStrength"] = evaluation.get("topStrength", "")
    data["mainGap"] = evaluation.get("mainGap", "")
    data["role"] = evaluation.get("role", "")
    data["evaluationStatus"] = data.get("cand_eval_status") or "pending"
    data.pop("cand_eval_status", None)
    data.pop("cand_job_title_snapshot", None)
    data.pop("joined_job_title", None)
    return data


def _log_shortlist_history(
    cur: sqlite3.Cursor,
    *,
    shortlist_id: int,
    candidate_id: int,
    job_id: int,
    action: str,
    changed_by: str,
    changed_by_name: str,
    from_status: Optional[str] = None,
    to_status: Optional[str] = None,
    notes: str = "",
    reason: str = "",
) -> None:
    cur.execute(
        """
        INSERT INTO shortlist_history (
            shortlist_id, candidate_id, job_id, action,
            from_status, to_status, notes, reason,
            changed_by, changed_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            shortlist_id,
            candidate_id,
            job_id,
            action,
            from_status,
            to_status,
            notes or "",
            reason or "",
            changed_by,
            changed_by_name or "",
        ),
    )
    act_name = "candidate_shortlisted" if to_status == "Shortlisted" and action in ("created", "restored") else ("candidate_rejected" if to_status == "Rejected" else f"shortlist_{action}")
    _safe_log_audit_tx(
        cur,
        action=act_name,
        category="Candidate Management",
        entity_type="shortlist",
        entity_id=shortlist_id,
        actor_user_id=changed_by,
        actor_name=changed_by_name or changed_by,
        candidate_id=candidate_id,
        previous_value=from_status,
        new_value=to_status,
        reason=reason or notes or "",
        source="User",
    )


def _shortlist_base_select() -> str:
    return """
        SELECT s.*,
               c.name AS candidate_name,
               c.email AS candidate_email,
               c.phone AS candidate_phone,
               c.filename AS filename,
               c.uploaded_at AS candidate_uploaded_at,
               c.evaluation_json AS evaluation_json,
               c.evaluation_status AS cand_eval_status,
               c.job_title_snapshot AS cand_job_title_snapshot,
               j.title AS joined_job_title
          FROM shortlists s
         INNER JOIN candidates c ON c.id = s.candidate_id
          LEFT JOIN jobs j ON j.id = s.job_id
    """


def get_shortlist_history(shortlist_id: int) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    rows = conn.execute(
        "SELECT * FROM shortlist_history WHERE shortlist_id = ? ORDER BY id DESC",
        (shortlist_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_shortlist_by_id(shortlist_id: int, include_history: bool = True) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute(
        f"{_shortlist_base_select()} WHERE s.id = ? AND c.user_id IS NOT NULL",
        (shortlist_id,),
    ).fetchone()
    conn.close()
    item = _row_to_shortlist(row)
    if item and include_history:
        item["history"] = get_shortlist_history(shortlist_id)
    return item


def get_candidate_shortlists(candidate_id: int) -> Dict[str, Any]:
    conn = get_db_connection()
    rows = conn.execute(
        f"{_shortlist_base_select()} WHERE s.candidate_id = ? AND c.user_id IS NOT NULL ORDER BY s.updated_at DESC, s.id DESC",
        (candidate_id,),
    ).fetchall()
    history_rows = conn.execute(
        """
        SELECT h.*, s.job_title_snapshot AS job_title
          FROM shortlist_history h
          LEFT JOIN shortlists s ON s.id = h.shortlist_id
         WHERE h.candidate_id = ?
         ORDER BY h.id DESC
        """,
        (candidate_id,),
    ).fetchall()
    conn.close()
    items = [_row_to_shortlist(r) for r in rows]
    return {
        "shortlists": items,
        "history": [dict(h) for h in history_rows],
    }


def list_shortlists(include_removed: bool = False) -> Dict[str, Any]:
    conn = get_db_connection()
    where_clause = "WHERE c.user_id IS NOT NULL"
    if not include_removed:
        where_clause += " AND s.is_removed = 0"
    rows = conn.execute(
        f"{_shortlist_base_select()} {where_clause} ORDER BY s.shortlisted_at DESC, s.id DESC"
    ).fetchall()

    summary_rows = conn.execute(
        """
        SELECT s.status, COUNT(*) AS cnt
          FROM shortlists s
         INNER JOIN candidates c ON c.id = s.candidate_id
         WHERE c.user_id IS NOT NULL AND s.is_removed = 0
         GROUP BY s.status
        """
    ).fetchall()
    conn.close()

    items = [_row_to_shortlist(r) for r in rows]
    counts_by_status = {row["status"]: int(row["cnt"]) for row in summary_rows}
    total_active = sum(counts_by_status.values())
    summary = {
        "total": total_active,
        "pending_review": counts_by_status.get("Pending Review", 0),
        "shortlisted": counts_by_status.get("Shortlisted", 0),
        "on_hold": counts_by_status.get("On Hold", 0),
        "rejected": counts_by_status.get("Rejected", 0),
        "moved_to_interview": counts_by_status.get("Moved to Interview", 0),
    }
    return {"shortlists": items, "summary": summary}


def _resolve_candidate_job_for_shortlist(
    candidate: Dict[str, Any],
    job_id: Optional[int] = None,
    job_master_id: Optional[int] = None,
) -> Dict[str, Any]:
    cand_job_id = candidate.get("job_id")
    if not cand_job_id:
        raise ValueError(f"Candidate '{candidate.get('name')}' is not associated with an evaluated job.")

    if job_id is not None and int(job_id) != int(cand_job_id):
        raise ValueError(f"Candidate '{candidate.get('name')}' is not associated with job ID {job_id}.")

    job = get_job_by_id(int(cand_job_id))
    if not job:
        raise ValueError(f"Job record {cand_job_id} for candidate '{candidate.get('name')}' was not found.")

    cand_master_id = candidate.get("job_master_id") or job.get("job_master_id")
    if job_master_id is not None:
        if not cand_master_id or int(cand_master_id) != int(job_master_id):
            raise ValueError(
                f"Candidate '{candidate.get('name')}' is not associated with the selected Job Master."
            )

    return {
        "job_id": int(cand_job_id),
        "job_master_id": cand_master_id,
        "job_title_snapshot": (
            candidate.get("job_title_snapshot")
            or candidate.get("joined_job_title")
            or job.get("title")
            or ""
        ),
    }


def shortlist_candidate(
    *,
    candidate_id: int,
    actor_user_id: str,
    actor_name: str,
    job_id: Optional[int] = None,
    job_master_id: Optional[int] = None,
    status_value: str = "Shortlisted",
    notes: str = "",
) -> Dict[str, Any]:
    uid = _require_user_id(actor_user_id)
    candidate = get_candidate_by_id(candidate_id)
    if not candidate:
        raise LookupError(f"Candidate with ID {candidate_id} not found.")

    resolved = _resolve_candidate_job_for_shortlist(candidate, job_id=job_id, job_master_id=job_master_id)
    target_job_id = resolved["job_id"]
    target_status = normalize_shortlist_status(status_value, default="Shortlisted")
    cleaned_notes = (notes or "").strip()

    conn = get_db_connection()
    cur = conn.cursor()
    existing = cur.execute(
        "SELECT * FROM shortlists WHERE candidate_id = ? AND job_id = ?",
        (candidate_id, target_job_id),
    ).fetchone()

    if existing is not None:
        if not existing["is_removed"]:
            conn.close()
            raise FileExistsError(
                f"Candidate '{candidate['name']}' is already shortlisted for '{resolved['job_title_snapshot']}'."
            )
        prev_status = existing["status"]
        cur.execute(
            """
            UPDATE shortlists
               SET status = ?,
                   notes = ?,
                   job_master_id = COALESCE(?, job_master_id),
                   job_title_snapshot = ?,
                   is_removed = 0,
                   removal_reason = '',
                   removed_by = NULL,
                   removed_by_name = '',
                   removed_at = NULL,
                   shortlisted_by = ?,
                   shortlisted_by_name = ?,
                   shortlisted_at = CURRENT_TIMESTAMP,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                target_status,
                cleaned_notes,
                resolved["job_master_id"],
                resolved["job_title_snapshot"],
                uid,
                actor_name or uid,
                uid,
                existing["id"],
            ),
        )
        _log_shortlist_history(
            cur,
            shortlist_id=existing["id"],
            candidate_id=candidate_id,
            job_id=target_job_id,
            action="restored",
            from_status=prev_status,
            to_status=target_status,
            notes=cleaned_notes,
            reason="Re-shortlisted candidate",
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )
        shortlist_id = existing["id"]
    else:
        cur.execute(
            """
            INSERT INTO shortlists (
                candidate_id, job_id, job_master_id, job_title_snapshot,
                status, notes, shortlisted_by, shortlisted_by_name,
                created_by, updated_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                candidate_id,
                target_job_id,
                resolved["job_master_id"],
                resolved["job_title_snapshot"],
                target_status,
                cleaned_notes,
                uid,
                actor_name or uid,
                uid,
                uid,
            ),
        )
        shortlist_id = cur.lastrowid
        _log_shortlist_history(
            cur,
            shortlist_id=shortlist_id,
            candidate_id=candidate_id,
            job_id=target_job_id,
            action="created",
            from_status=None,
            to_status=target_status,
            notes=cleaned_notes,
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )

    conn.commit()
    conn.close()

    try:
        cand = get_candidate_by_id(candidate_id)
        if cand:
            c2 = get_db_connection()
            _create_notifications_tx(
                c2.cursor(),
                event_type="candidate_shortlisted",
                title=f"Candidate Shortlisted: {cand['name']}",
                message=f"{cand['name']} was shortlisted for {resolved.get('job_title_snapshot') or cand.get('job_title_snapshot') or 'role'} ({target_status}) by {actor_name or uid}.",
                candidate_id=candidate_id,
                interview_round_id=None,
                interviewer_user_ids=[],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
                idempotency_key=f"shortlist:{shortlist_id}:{target_status}",
            )
            if target_status == "Shortlisted":
                _safe_trigger_workflow_email_tx(
                    c2.cursor(),
                    event_key="candidate_shortlisted",
                    candidate_id=candidate_id,
                    actor_user_id=uid,
                    actor_name=actor_name or uid,
                    idempotency_key=f"email:shortlist:{shortlist_id}:{target_status}",
                    extra_vars={"notes": cleaned_notes},
                )
            c2.commit()
            c2.close()
    except Exception:
        pass
    return get_shortlist_by_id(shortlist_id) or {}


def update_shortlist_status(
    *,
    shortlist_id: int,
    new_status: str,
    actor_user_id: str,
    actor_name: str,
    notes: Optional[str] = None,
    reason: str = "",
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    current = get_shortlist_by_id(shortlist_id, include_history=False)
    if not current:
        return None
    if current["is_removed"]:
        raise ValueError("Cannot update status of a removed shortlist record.")

    target_status = normalize_shortlist_status(new_status)
    next_notes = notes.strip() if notes is not None else (current.get("notes") or "")

    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        UPDATE shortlists
           SET status = ?,
               notes = ?,
               updated_by = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (target_status, next_notes, uid, shortlist_id),
    )
    if target_status != current["status"] or (notes is not None and next_notes != (current.get("notes") or "")):
        _log_shortlist_history(
            cur,
            shortlist_id=shortlist_id,
            candidate_id=current["candidate_id"],
            job_id=current["job_id"],
            action="status_changed" if target_status != current["status"] else "notes_updated",
            from_status=current["status"],
            to_status=target_status,
            notes=next_notes,
            reason=(reason or "").strip(),
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )
    conn.commit()
    conn.close()
    return get_shortlist_by_id(shortlist_id)


def update_shortlist_notes(
    *,
    shortlist_id: int,
    notes: str,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    current = get_shortlist_by_id(shortlist_id, include_history=False)
    if not current:
        return None
    if current["is_removed"]:
        raise ValueError("Cannot edit notes on a removed shortlist record.")

    cleaned_notes = (notes or "").strip()
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        UPDATE shortlists
           SET notes = ?,
               updated_by = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (cleaned_notes, uid, shortlist_id),
    )
    _log_shortlist_history(
        cur,
        shortlist_id=shortlist_id,
        candidate_id=current["candidate_id"],
        job_id=current["job_id"],
        action="notes_updated",
        from_status=current["status"],
        to_status=current["status"],
        notes=cleaned_notes,
        changed_by=uid,
        changed_by_name=actor_name or uid,
    )
    conn.commit()
    conn.close()
    return get_shortlist_by_id(shortlist_id)


def remove_from_shortlist(
    *,
    shortlist_id: int,
    reason: str,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_reason = (reason or "").strip()
    if not cleaned_reason:
        raise ValueError("A removal reason is required.")

    current = get_shortlist_by_id(shortlist_id, include_history=False)
    if not current:
        return None
    if current["is_removed"]:
        raise ValueError("Candidate has already been removed from this shortlist.")

    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        UPDATE shortlists
           SET is_removed = 1,
               removal_reason = ?,
               removed_by = ?,
               removed_by_name = ?,
               removed_at = CURRENT_TIMESTAMP,
               updated_by = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (cleaned_reason, uid, actor_name or uid, uid, shortlist_id),
    )
    _log_shortlist_history(
        cur,
        shortlist_id=shortlist_id,
        candidate_id=current["candidate_id"],
        job_id=current["job_id"],
        action="removed",
        from_status=current["status"],
        to_status=current["status"],
        reason=cleaned_reason,
        changed_by=uid,
        changed_by_name=actor_name or uid,
    )
    conn.commit()
    conn.close()
    return get_shortlist_by_id(shortlist_id)


# ----------------------------------------------------------------------------
# Interview Workflow Builder, Versioning & Process Initialization (Part 3)
# ----------------------------------------------------------------------------

WORKFLOW_INTERVIEW_TYPES = (
    "HR Screening",
    "Technical Interview",
    "Coding / Practical Assessment",
    "Technical Manager Round",
    "Project / Domain Discussion",
    "Final Management Round",
    "Custom Round",
)

WORKFLOW_DECISION_OPTIONS = (
    "Pass",
    "Fail",
    "Hold",
    "Needs Further Review",
)


def normalize_workflow_interview_type(value: Optional[str]) -> str:
    raw = (value or "").strip()
    if not raw:
        raise ValueError("Interview type is required for every round.")
    lookup = {t.lower(): t for t in WORKFLOW_INTERVIEW_TYPES}
    matched = lookup.get(raw.lower())
    if not matched:
        raise ValueError(
            f"Invalid interview type '{value}'. Must be one of: {', '.join(WORKFLOW_INTERVIEW_TYPES)}."
        )
    return matched


def _validate_and_normalize_rounds(raw_rounds: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw_rounds, list) or len(raw_rounds) == 0:
        raise ValueError("A workflow must define at least one interview round.")

    # Preserve caller order or sequence order if supplied cleanly without breaking reordering
    valid_decisions = set(WORKFLOW_DECISION_OPTIONS)
    normalized: List[Dict[str, Any]] = []

    for idx, item in enumerate(raw_rounds, start=1):
        if not isinstance(item, dict):
            raise ValueError(f"Round #{idx} must be an object.")
        round_name = str(item.get("round_name") or "").strip()
        if not round_name:
            raise ValueError(f"Round #{idx}: round name is required.")
        if len(round_name) > 150:
            raise ValueError(f"Round #{idx}: round name must be 150 characters or fewer.")

        interview_type = normalize_workflow_interview_type(item.get("interview_type"))
        description = str(item.get("description") or "").strip()

        raw_duration = item.get("duration_minutes", 45)
        try:
            duration = int(raw_duration)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Round '{round_name}': duration must be a valid number of minutes.") from exc
        if duration < 5 or duration > 480:
            raise ValueError(f"Round '{round_name}': duration must be between 5 and 480 minutes.")

        is_mandatory = bool(item.get("is_mandatory", True))
        approval_required = bool(item.get("approval_required", True))
        allow_multiple_interviewers = bool(item.get("allow_multiple_interviewers", False))
        scoring_enabled = bool(item.get("scoring_enabled", False))
        written_feedback_mandatory = bool(item.get("written_feedback_mandatory", True))
        decision_mandatory = bool(item.get("decision_mandatory", True))

        min_passing_criteria = str(item.get("min_passing_criteria") or "").strip()
        min_passing_score = item.get("min_passing_score")
        if scoring_enabled:
            if min_passing_score is not None and min_passing_score != "":
                try:
                    min_passing_score = float(min_passing_score)
                except (TypeError, ValueError) as exc:
                    raise ValueError(
                        f"Round '{round_name}': minimum passing score must be numeric."
                    ) from exc
                if min_passing_score < 0 or min_passing_score > 100:
                    raise ValueError(
                        f"Round '{round_name}': minimum passing score must be between 0 and 100."
                    )
            else:
                min_passing_score = None
        else:
            min_passing_score = None

        raw_options = item.get("decision_options")
        if isinstance(raw_options, list) and len(raw_options) > 0:
            cleaned_opts = [
                opt for opt in WORKFLOW_DECISION_OPTIONS if opt in {str(o).strip() for o in raw_options}
            ]
            if not cleaned_opts:
                cleaned_opts = list(WORKFLOW_DECISION_OPTIONS)
        else:
            cleaned_opts = list(WORKFLOW_DECISION_OPTIONS)

        for opt in cleaned_opts:
            if opt not in valid_decisions:
                raise ValueError(f"Round '{round_name}': unsupported decision option '{opt}'.")

        interviewer_instructions = str(item.get("interviewer_instructions") or "").strip()
        approval_rule = _normalize_approval_rule_dict(
            item.get("approval_rule"),
            approval_required=approval_required,
            round_name=round_name,
        )

        normalized.append(
            {
                "sequence_order": idx,
                "round_name": round_name,
                "interview_type": interview_type,
                "description": description,
                "duration_minutes": duration,
                "is_mandatory": is_mandatory,
                "approval_required": approval_required,
                "allow_multiple_interviewers": allow_multiple_interviewers,
                "scoring_enabled": scoring_enabled,
                "min_passing_score": min_passing_score,
                "min_passing_criteria": min_passing_criteria,
                "written_feedback_mandatory": written_feedback_mandatory,
                "decision_mandatory": decision_mandatory,
                "decision_options": cleaned_opts,
                "interviewer_instructions": interviewer_instructions,
                "approval_rule": approval_rule,
            }
        )

    return normalized


def _row_to_round(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    raw_opts = d.pop("decision_options_json", None)
    try:
        options = json.loads(raw_opts) if raw_opts else list(WORKFLOW_DECISION_OPTIONS)
    except (TypeError, ValueError):
        options = list(WORKFLOW_DECISION_OPTIONS)
    return {
        "id": d["id"],
        "workflow_id": d["workflow_id"],
        "workflow_version_id": d["workflow_version_id"],
        "sequence_order": d["sequence_order"],
        "round_name": d["round_name"],
        "interview_type": d["interview_type"],
        "description": d.get("description") or "",
        "duration_minutes": d["duration_minutes"],
        "is_mandatory": bool(d.get("is_mandatory", 1)),
        "approval_required": bool(d.get("approval_required", 1)),
        "allow_multiple_interviewers": bool(d.get("allow_multiple_interviewers", 0)),
        "scoring_enabled": bool(d.get("scoring_enabled", 0)),
        "min_passing_score": d.get("min_passing_score"),
        "min_passing_criteria": d.get("min_passing_criteria") or "",
        "written_feedback_mandatory": bool(d.get("written_feedback_mandatory", 1)),
        "decision_mandatory": bool(d.get("decision_mandatory", 1)),
        "decision_options": options if isinstance(options, list) else list(WORKFLOW_DECISION_OPTIONS),
        "interviewer_instructions": d.get("interviewer_instructions") or "",
        "created_at": d.get("created_at"),
    }


def _get_version_rounds(conn: sqlite3.Connection, workflow_version_id: Optional[int]) -> List[Dict[str, Any]]:
    if not workflow_version_id:
        return []
    rows = conn.execute(
        """
        SELECT * FROM workflow_rounds
         WHERE workflow_version_id = ?
           AND COALESCE(is_candidate_specific_additional, 0) = 0
         ORDER BY sequence_order ASC, id ASC
        """,
        (workflow_version_id,),
    ).fetchall()
    round_ids = [int(r["id"]) for r in rows]
    rule_map: Dict[int, Dict[str, Any]] = {}
    if round_ids:
        placeholders = ",".join("?" for _ in round_ids)
        rule_rows = conn.execute(
            f"SELECT * FROM approval_rules WHERE workflow_round_id IN ({placeholders})",
            tuple(round_ids),
        ).fetchall()
        for rr in rule_rows:
            rule_map[int(rr["workflow_round_id"])] = _hydrate_approval_rule_row(rr)

    hydrated = []
    for r in rows:
        item = _row_to_round(r)
        item["approval_rule"] = rule_map.get(int(item["id"])) or _default_approval_rule(
            approval_required=bool(item.get("approval_required", True))
        )
        hydrated.append(item)
    return hydrated


def _get_workflow_versions(conn: sqlite3.Connection, workflow_id: int) -> List[Dict[str, Any]]:
    ver_rows = conn.execute(
        """
        SELECT v.*,
               (SELECT COUNT(*) FROM workflow_rounds wr WHERE wr.workflow_version_id = v.id AND COALESCE(wr.is_candidate_specific_additional, 0) = 0) AS round_count,
               (SELECT COUNT(*) FROM candidate_interview_processes cip WHERE cip.workflow_version_id = v.id) AS candidate_count
          FROM workflow_versions v
         WHERE v.workflow_id = ?
         ORDER BY v.version_number DESC, v.id DESC
        """,
        (workflow_id,),
    ).fetchall()
    return [dict(v) for v in ver_rows]


def _hydrate_workflow_row(
    conn: sqlite3.Connection,
    row: Optional[sqlite3.Row],
    *,
    include_versions: bool = False,
) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    d = dict(row)
    rounds = _get_version_rounds(conn, d.get("current_version_id"))
    process_count = conn.execute(
        "SELECT COUNT(*) FROM candidate_interview_processes WHERE workflow_id = ?",
        (d["id"],),
    ).fetchone()[0]
    d["round_count"] = len(rounds)
    d["rounds"] = rounds
    d["active_process_count"] = int(process_count or 0)
    d["total_duration_minutes"] = sum(int(r.get("duration_minutes") or 0) for r in rounds)
    if include_versions:
        d["versions"] = _get_workflow_versions(conn, d["id"])
    return d


def _workflow_base_select() -> str:
    return """
        SELECT w.*,
               COALESCE(jm.job_title, w.job_title_snapshot, '') AS resolved_job_title,
               jm.department AS job_department
          FROM interview_workflows w
          LEFT JOIN job_masters jm ON jm.id = w.job_master_id
    """


def get_interview_workflow_by_id(
    workflow_id: int,
    *,
    include_versions: bool = True,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute(f"{_workflow_base_select()} WHERE w.id = ?", (workflow_id,)).fetchone()
    if not row:
        conn.close()
        return None
    result = _hydrate_workflow_row(conn, row, include_versions=include_versions)
    if result:
        result["job_title"] = result.pop("resolved_job_title", "") or result.get("job_title_snapshot") or ""
    conn.close()
    return result


def list_interview_workflows(
    *,
    q: Optional[str] = None,
    job_master_id: Optional[int] = None,
    status: Optional[str] = None,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    rows = conn.execute(
        f"{_workflow_base_select()} ORDER BY CASE WHEN w.status = 'active' THEN 0 ELSE 1 END, w.updated_at DESC, w.id DESC"
    ).fetchall()
    items: List[Dict[str, Any]] = []
    for row in rows:
        item = _hydrate_workflow_row(conn, row, include_versions=False)
        if not item:
            continue
        item["job_title"] = item.pop("resolved_job_title", "") or item.get("job_title_snapshot") or ""
        items.append(item)
    conn.close()

    if job_master_id is not None:
        items = [it for it in items if it.get("job_master_id") == job_master_id]
    if status and status.strip().lower() in ("active", "inactive"):
        target = status.strip().lower()
        items = [it for it in items if it.get("status") == target]
    if q and q.strip():
        needle = q.strip().lower()
        items = [
            it
            for it in items
            if needle in (it.get("name") or "").lower()
            or needle in (it.get("description") or "").lower()
            or needle in (it.get("job_title") or "").lower()
        ]
    return items


def _insert_version_and_rounds_tx(
    cur: sqlite3.Cursor,
    *,
    workflow_id: int,
    version_number: int,
    name: str,
    description: str,
    change_note: str,
    rounds: List[Dict[str, Any]],
    actor_user_id: str,
    actor_name: str,
) -> int:
    cur.execute(
        """
        INSERT INTO workflow_versions (
            workflow_id, version_number, name, description, change_note, created_by, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (workflow_id, version_number, name, description, change_note, actor_user_id, actor_name),
    )
    version_id = cur.lastrowid

    for r in rounds:
        cur.execute(
            """
            INSERT INTO workflow_rounds (
                workflow_id, workflow_version_id, sequence_order, round_name, interview_type,
                description, duration_minutes, is_mandatory, approval_required,
                allow_multiple_interviewers, scoring_enabled, min_passing_score,
                min_passing_criteria, written_feedback_mandatory, decision_mandatory,
                decision_options_json, interviewer_instructions, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                workflow_id,
                version_id,
                r["sequence_order"],
                r["round_name"],
                r["interview_type"],
                r["description"],
                r["duration_minutes"],
                1 if r["is_mandatory"] else 0,
                1 if r["approval_required"] else 0,
                1 if r["allow_multiple_interviewers"] else 0,
                1 if r["scoring_enabled"] else 0,
                r["min_passing_score"],
                r["min_passing_criteria"],
                1 if r["written_feedback_mandatory"] else 0,
                1 if r["decision_mandatory"] else 0,
                json.dumps(r["decision_options"]),
                r["interviewer_instructions"],
                actor_user_id,
            ),
        )
        wr_id = int(cur.lastrowid)
        rule = r.get("approval_rule") or _default_approval_rule(approval_required=bool(r["approval_required"]))
        cur.execute(
            """
            INSERT INTO approval_rules (
                workflow_id, workflow_version_id, workflow_round_id,
                approval_required, approval_mode, approval_requirement, quorum_count,
                approver_roles_json, approver_user_ids_json,
                require_approval_comment, require_rejection_reason,
                allow_interviewer_self_approval, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                workflow_id,
                version_id,
                wr_id,
                1 if rule["approval_required"] else 0,
                rule["approval_mode"],
                rule["approval_requirement"],
                int(rule["quorum_count"]),
                json.dumps(rule["approver_roles"]),
                json.dumps(rule["approver_user_ids"]),
                1 if rule["require_approval_comment"] else 0,
                1 if rule["require_rejection_reason"] else 0,
                1 if rule["allow_interviewer_self_approval"] else 0,
                actor_user_id,
            ),
        )
    return version_id


def _apply_job_assignment_tx(
    cur: sqlite3.Cursor,
    *,
    workflow_id: int,
    job_master_id: Optional[int],
    activate: bool,
    replace_existing: bool,
    actor_user_id: str,
    actor_name: str,
) -> tuple[Optional[int], str, str]:
    """
    Validate and synchronize interview_workflows + job_workflow_assignments inside a transaction.
    Enforces single active workflow per job unless replace_existing=True.
    """
    job_title_snapshot = ""
    if job_master_id is not None:
        jm = cur.execute(
            "SELECT id, job_title FROM job_masters WHERE id = ? AND user_id IS NOT NULL",
            (job_master_id,),
        ).fetchone()
        if not jm:
            raise LookupError(f"Job Master ID {job_master_id} not found.")
        job_title_snapshot = jm["job_title"]

    if activate and job_master_id is None:
        raise ValueError("Assign a Job Master record before activating this workflow.")

    next_status = "active" if activate else "inactive"

    if activate and job_master_id is not None:
        conflict = cur.execute(
            """
            SELECT jwa.id AS assignment_id, w.id AS workflow_id, w.name AS workflow_name
              FROM job_workflow_assignments jwa
              JOIN interview_workflows w ON w.id = jwa.workflow_id
             WHERE jwa.job_master_id = ? AND jwa.is_active = 1 AND w.id != ?
            """,
            (job_master_id, workflow_id),
        ).fetchone()
        if not conflict:
            conflict_wf = cur.execute(
                """
                SELECT id AS workflow_id, name AS workflow_name
                  FROM interview_workflows
                 WHERE job_master_id = ? AND status = 'active' AND id != ?
                """,
                (job_master_id, workflow_id),
            ).fetchone()
            conflict = conflict_wf

        if conflict:
            if not replace_existing:
                raise FileExistsError(
                    f"Job '{job_title_snapshot}' already has an active workflow ('{conflict['workflow_name']}'). "
                    "Deactivate it or confirm replacement."
                )
            cur.execute(
                """
                UPDATE job_workflow_assignments
                   SET is_active = 0, deactivated_at = CURRENT_TIMESTAMP
                 WHERE job_master_id = ? AND is_active = 1 AND workflow_id != ?
                """,
                (job_master_id, workflow_id),
            )
            cur.execute(
                """
                UPDATE interview_workflows
                   SET status = 'inactive', updated_by = ?, updated_by_name = ?, updated_at = CURRENT_TIMESTAMP
                 WHERE job_master_id = ? AND status = 'active' AND id != ?
                """,
                (actor_user_id, actor_name, job_master_id, workflow_id),
            )

    # Clear active assignments if workflow is becoming inactive or reassigned away from another job
    cur.execute(
        """
        UPDATE job_workflow_assignments
           SET is_active = 0, deactivated_at = CURRENT_TIMESTAMP
         WHERE workflow_id = ? AND is_active = 1
           AND (? IS NULL OR job_master_id != ? OR ? = 0)
        """,
        (workflow_id, job_master_id, job_master_id, 1 if activate else 0),
    )

    if job_master_id is not None:
        existing_pair = cur.execute(
            "SELECT id FROM job_workflow_assignments WHERE job_master_id = ? AND workflow_id = ?",
            (job_master_id, workflow_id),
        ).fetchone()
        if existing_pair:
            cur.execute(
                """
                UPDATE job_workflow_assignments
                   SET is_active = ?,
                       assigned_by = ?,
                       assigned_by_name = ?,
                       assigned_at = CURRENT_TIMESTAMP,
                       deactivated_at = CASE WHEN ? = 1 THEN NULL ELSE COALESCE(deactivated_at, CURRENT_TIMESTAMP) END
                 WHERE id = ?
                """,
                (1 if activate else 0, actor_user_id, actor_name, 1 if activate else 0, existing_pair["id"]),
            )
        else:
            cur.execute(
                """
                INSERT INTO job_workflow_assignments (
                    job_master_id, workflow_id, is_active, assigned_by, assigned_by_name, deactivated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    job_master_id,
                    workflow_id,
                    1 if activate else 0,
                    actor_user_id,
                    actor_name,
                    None if activate else datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                ),
            )

    return job_master_id, job_title_snapshot, next_status


def create_interview_workflow(
    *,
    name: str,
    description: str = "",
    job_master_id: Optional[int] = None,
    status_value: str = "inactive",
    replace_existing: bool = False,
    rounds: List[Dict[str, Any]],
    actor_user_id: str,
    actor_name: str,
) -> Dict[str, Any]:
    uid = _require_user_id(actor_user_id)
    cleaned_name = (name or "").strip()
    if not cleaned_name:
        raise ValueError("Workflow name is required.")

    activate = (status_value or "inactive").strip().lower() == "active"
    if (status_value or "inactive").strip().lower() not in ("active", "inactive"):
        raise ValueError("Workflow status must be 'active' or 'inactive'.")

    normalized_rounds = _validate_and_normalize_rounds(rounds)

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        jm_id = job_master_id if job_master_id else None
        job_title_snapshot = ""
        if jm_id is not None:
            jm_row = cur.execute(
                "SELECT id, job_title FROM job_masters WHERE id = ? AND user_id IS NOT NULL",
                (jm_id,),
            ).fetchone()
            if not jm_row:
                raise LookupError(f"Job Master ID {jm_id} not found.")
            job_title_snapshot = jm_row["job_title"]

        cur.execute(
            """
            INSERT INTO interview_workflows (
                name, description, job_master_id, job_title_snapshot, status,
                current_version_number, created_by, created_by_name, updated_by, updated_by_name
            ) VALUES (?, ?, ?, ?, 'inactive', 1, ?, ?, ?, ?)
            """,
            (
                cleaned_name,
                (description or "").strip(),
                jm_id,
                job_title_snapshot,
                uid,
                actor_name or uid,
                uid,
                actor_name or uid,
            ),
        )
        workflow_id = cur.lastrowid

        version_id = _insert_version_and_rounds_tx(
            cur,
            workflow_id=workflow_id,
            version_number=1,
            name=cleaned_name,
            description=(description or "").strip(),
            change_note="Initial workflow configuration",
            rounds=normalized_rounds,
            actor_user_id=uid,
            actor_name=actor_name or uid,
        )

        _, final_job_title, next_status = _apply_job_assignment_tx(
            cur,
            workflow_id=workflow_id,
            job_master_id=jm_id,
            activate=activate,
            replace_existing=replace_existing,
            actor_user_id=uid,
            actor_name=actor_name or uid,
        )

        cur.execute(
            """
            UPDATE interview_workflows
               SET current_version_id = ?,
                   status = ?,
                   job_title_snapshot = ?,
                   updated_by = ?,
                   updated_by_name = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (version_id, next_status, final_job_title, uid, actor_name or uid, workflow_id),
        )
        _safe_log_audit_tx(
            cur,
            category="Workflow / Interview",
            action="workflow_created",
            entity_type="interview_workflow",
            entity_id=workflow_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            reason=f"Created workflow '{cleaned_name}' (status={next_status})",
            job_master_id=jm_id if jm_id else None,
            new_value={"name": cleaned_name, "rounds_count": len(normalized_rounds), "status": next_status},
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_workflow_by_id(workflow_id, include_versions=True) or {}


def update_interview_workflow(
    workflow_id: int,
    *,
    name: str,
    description: str = "",
    job_master_id: Optional[int] = None,
    status_value: Optional[str] = None,
    replace_existing: bool = False,
    change_note: str = "",
    rounds: List[Dict[str, Any]],
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    """
    Save edited workflow as a NEW immutable workflow_version + new workflow_rounds rows.
    Existing candidates keep their pinned workflow_version_id untouched.
    """
    uid = _require_user_id(actor_user_id)
    cleaned_name = (name or "").strip()
    if not cleaned_name:
        raise ValueError("Workflow name is required.")
    normalized_rounds = _validate_and_normalize_rounds(rounds)

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        existing = cur.execute(
            "SELECT * FROM interview_workflows WHERE id = ?",
            (workflow_id,),
        ).fetchone()
        if not existing:
            conn.rollback()
            return None

        desired_status = (status_value if status_value is not None else existing["status"]).strip().lower()
        if desired_status not in ("active", "inactive"):
            raise ValueError("Workflow status must be 'active' or 'inactive'.")
        activate = desired_status == "active"

        target_jm_id = job_master_id if job_master_id is not None else existing["job_master_id"]
        next_version_number = int(existing["current_version_number"] or 1) + 1

        new_version_id = _insert_version_and_rounds_tx(
            cur,
            workflow_id=workflow_id,
            version_number=next_version_number,
            name=cleaned_name,
            description=(description or "").strip(),
            change_note=(change_note or "").strip() or f"Updated to version {next_version_number}",
            rounds=normalized_rounds,
            actor_user_id=uid,
            actor_name=actor_name or uid,
        )

        final_jm_id, final_job_title, next_status = _apply_job_assignment_tx(
            cur,
            workflow_id=workflow_id,
            job_master_id=target_jm_id if target_jm_id else None,
            activate=activate,
            replace_existing=replace_existing,
            actor_user_id=uid,
            actor_name=actor_name or uid,
        )

        cur.execute(
            """
            UPDATE interview_workflows
               SET name = ?,
                   description = ?,
                   job_master_id = ?,
                   job_title_snapshot = ?,
                   status = ?,
                   current_version_id = ?,
                   current_version_number = ?,
                   updated_by = ?,
                   updated_by_name = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                cleaned_name,
                (description or "").strip(),
                final_jm_id,
                final_job_title,
                next_status,
                new_version_id,
                next_version_number,
                uid,
                actor_name or uid,
                workflow_id,
            ),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_workflow_by_id(workflow_id, include_versions=True)


def activate_interview_workflow(
    workflow_id: int,
    *,
    job_master_id: Optional[int] = None,
    replace_existing: bool = False,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        existing = cur.execute("SELECT * FROM interview_workflows WHERE id = ?", (workflow_id,)).fetchone()
        if not existing:
            conn.rollback()
            return None

        target_jm_id = job_master_id if job_master_id is not None else existing["job_master_id"]
        final_jm_id, final_job_title, _ = _apply_job_assignment_tx(
            cur,
            workflow_id=workflow_id,
            job_master_id=target_jm_id if target_jm_id else None,
            activate=True,
            replace_existing=replace_existing,
            actor_user_id=uid,
            actor_name=actor_name or uid,
        )
        cur.execute(
            """
            UPDATE interview_workflows
               SET job_master_id = ?,
                   job_title_snapshot = ?,
                   status = 'active',
                   updated_by = ?,
                   updated_by_name = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (final_jm_id, final_job_title, uid, actor_name or uid, workflow_id),
        )
        _safe_log_audit_tx(
            cur,
            category="Workflow / Interview",
            action="workflow_activated",
            entity_type="interview_workflow",
            entity_id=workflow_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            reason=f"Activated workflow '{existing['name']}'",
            job_master_id=final_jm_id if final_jm_id else None,
            new_value={"status": "active"},
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_workflow_by_id(workflow_id, include_versions=True)


def deactivate_interview_workflow(
    workflow_id: int,
    *,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        existing = cur.execute("SELECT * FROM interview_workflows WHERE id = ?", (workflow_id,)).fetchone()
        if not existing:
            conn.rollback()
            return None

        cur.execute(
            """
            UPDATE job_workflow_assignments
               SET is_active = 0, deactivated_at = CURRENT_TIMESTAMP
             WHERE workflow_id = ? AND is_active = 1
            """,
            (workflow_id,),
        )
        cur.execute(
            """
            UPDATE interview_workflows
               SET status = 'inactive',
                   updated_by = ?,
                   updated_by_name = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (uid, actor_name or uid, workflow_id),
        )
        _safe_log_audit_tx(
            cur,
            category="Workflow / Interview",
            action="workflow_deactivated",
            entity_type="interview_workflow",
            entity_id=workflow_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            reason=f"Deactivated workflow '{existing['name']}'",
            job_master_id=existing["job_master_id"],
            new_value={"status": "inactive"},
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_workflow_by_id(workflow_id, include_versions=True)


def duplicate_interview_workflow(
    workflow_id: int,
    *,
    new_name: Optional[str] = None,
    target_job_master_id: Optional[int] = None,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    source = get_interview_workflow_by_id(workflow_id, include_versions=False)
    if not source:
        return None
    copy_name = (new_name or "").strip() or f"{source['name']} (Copy)"
    return create_interview_workflow(
        name=copy_name,
        description=source.get("description") or "",
        job_master_id=target_job_master_id,
        status_value="inactive",
        replace_existing=False,
        rounds=source.get("rounds") or [],
        actor_user_id=actor_user_id,
        actor_name=actor_name,
    )


def get_active_workflow_for_job(
    *,
    job_master_id: Optional[int] = None,
    job_title: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    resolved_jm_id = job_master_id
    if resolved_jm_id is None and job_title and job_title.strip():
        jm_row = conn.execute(
            "SELECT id FROM job_masters WHERE job_title = ? COLLATE NOCASE AND user_id IS NOT NULL ORDER BY id DESC LIMIT 1",
            (job_title.strip(),),
        ).fetchone()
        if jm_row:
            resolved_jm_id = jm_row["id"]

    if resolved_jm_id is None:
        conn.close()
        return None

    row = conn.execute(
        f"""
        {_workflow_base_select()}
          JOIN job_workflow_assignments jwa ON jwa.workflow_id = w.id
         WHERE jwa.job_master_id = ? AND jwa.is_active = 1 AND w.status = 'active'
         ORDER BY jwa.id DESC LIMIT 1
        """,
        (resolved_jm_id,),
    ).fetchone()
    if not row:
        row = conn.execute(
            f"""
            {_workflow_base_select()}
             WHERE w.job_master_id = ? AND w.status = 'active'
             ORDER BY w.updated_at DESC, w.id DESC LIMIT 1
            """,
            (resolved_jm_id,),
        ).fetchone()
    if not row:
        conn.close()
        return None

    result = _hydrate_workflow_row(conn, row, include_versions=False)
    if result:
        result["job_title"] = result.pop("resolved_job_title", "") or result.get("job_title_snapshot") or ""
    conn.close()
    return result


def list_workflows_for_job(job_master_id: int) -> Dict[str, Any]:
    active_wf = get_active_workflow_for_job(job_master_id=job_master_id)
    all_for_job = list_interview_workflows(job_master_id=job_master_id)
    return {
        "job_master_id": job_master_id,
        "active_workflow": active_wf,
        "workflows": all_for_job,
    }


def assign_workflow_to_job(
    workflow_id: int,
    job_master_id: int,
    *,
    activate: bool = True,
    replace_existing: bool = False,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        existing = cur.execute("SELECT * FROM interview_workflows WHERE id = ?", (workflow_id,)).fetchone()
        if not existing:
            conn.rollback()
            return None

        final_jm_id, final_job_title, next_status = _apply_job_assignment_tx(
            cur,
            workflow_id=workflow_id,
            job_master_id=job_master_id,
            activate=activate,
            replace_existing=replace_existing,
            actor_user_id=uid,
            actor_name=actor_name or uid,
        )
        cur.execute(
            """
            UPDATE interview_workflows
               SET job_master_id = ?,
                   job_title_snapshot = ?,
                   status = ?,
                   updated_by = ?,
                   updated_by_name = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (final_jm_id, final_job_title, next_status, uid, actor_name or uid, workflow_id),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_workflow_by_id(workflow_id, include_versions=True)


def build_workflow_preview(
    *,
    name: str,
    description: str = "",
    job_master_id: Optional[int] = None,
    rounds: List[Dict[str, Any]],
) -> Dict[str, Any]:
    cleaned_name = (name or "").strip()
    if not cleaned_name:
        raise ValueError("Workflow name is required.")
    normalized_rounds = _validate_and_normalize_rounds(rounds)

    job_title = "Unassigned"
    if job_master_id:
        jm = get_job_master_by_id(job_master_id, workspace_wide=True)
        if not jm:
            raise LookupError(f"Job Master ID {job_master_id} not found.")
        job_title = jm["job_title"]

    return {
        "workflow_name": cleaned_name,
        "description": (description or "").strip(),
        "job_master_id": job_master_id,
        "job_title": job_title,
        "total_rounds": len(normalized_rounds),
        "total_duration_minutes": sum(r["duration_minutes"] for r in normalized_rounds),
        "mandatory_rounds_count": sum(1 for r in normalized_rounds if r["is_mandatory"]),
        "approval_required_count": sum(1 for r in normalized_rounds if r["approval_required"]),
        "rounds": normalized_rounds,
    }


def _hydrate_process_row(conn: sqlite3.Connection, row: Optional[sqlite3.Row]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    d = dict(row)
    rounds = _get_version_rounds(conn, d.get("workflow_version_id"))
    d["round_count"] = len(rounds)
    d["rounds"] = rounds
    return d


def get_candidate_interview_process(
    candidate_id: int,
    *,
    job_id: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    if job_id is not None:
        row = conn.execute(
            """
            SELECT cip.*, w.current_version_number AS latest_workflow_version_number, w.status AS workflow_current_status
              FROM candidate_interview_processes cip
              LEFT JOIN interview_workflows w ON w.id = cip.workflow_id
             WHERE cip.candidate_id = ? AND cip.job_id = ?
             ORDER BY cip.id DESC LIMIT 1
            """,
            (candidate_id, job_id),
        ).fetchone()
    else:
        row = conn.execute(
            """
            SELECT cip.*, w.current_version_number AS latest_workflow_version_number, w.status AS workflow_current_status
              FROM candidate_interview_processes cip
              LEFT JOIN interview_workflows w ON w.id = cip.workflow_id
             WHERE cip.candidate_id = ?
             ORDER BY cip.id DESC LIMIT 1
            """,
            (candidate_id,),
        ).fetchone()
    result = _hydrate_process_row(conn, row)
    conn.close()
    return result


def initiate_candidate_interview_process(
    *,
    candidate_id: int,
    shortlist_id: Optional[int] = None,
    workflow_id: Optional[int] = None,
    notes: str = "",
    actor_user_id: str,
    actor_name: str,
) -> Dict[str, Any]:
    uid = _require_user_id(actor_user_id)
    cand = get_candidate_by_id(candidate_id)
    if not cand:
        raise LookupError(f"Candidate with ID {candidate_id} not found.")

    job_id = cand.get("job_id")
    if not job_id:
        raise ValueError("Candidate is not linked to an evaluated job record.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")

        if shortlist_id is not None:
            sl_row = cur.execute(
                "SELECT * FROM shortlists WHERE id = ? AND candidate_id = ?",
                (shortlist_id, candidate_id),
            ).fetchone()
        else:
            sl_row = cur.execute(
                "SELECT * FROM shortlists WHERE candidate_id = ? AND job_id = ? AND is_removed = 0 LIMIT 1",
                (candidate_id, job_id),
            ).fetchone()

        if not sl_row or sl_row["is_removed"]:
            raise ValueError("Candidate must be actively shortlisted before initiating an interview process.")
        if sl_row["status"] == "Rejected":
            raise ValueError("Cannot initiate an interview process for a Rejected shortlist entry.")

        dup = cur.execute(
            "SELECT id FROM candidate_interview_processes WHERE candidate_id = ? AND job_id = ?",
            (candidate_id, job_id),
        ).fetchone()
        if dup:
            raise FileExistsError("An interview process is already initialized for this candidate and job.")

        resolved_jm_id = sl_row["job_master_id"] or cand.get("job_master_id")
        resolved_job_title = (
            sl_row["job_title_snapshot"]
            or cand.get("job_title_snapshot")
            or cand.get("job_title")
            or ""
        )
        if resolved_jm_id is None and resolved_job_title.strip():
            jm_match = cur.execute(
                "SELECT id FROM job_masters WHERE job_title = ? COLLATE NOCASE AND user_id IS NOT NULL ORDER BY id DESC LIMIT 1",
                (resolved_job_title.strip(),),
            ).fetchone()
            if jm_match:
                resolved_jm_id = jm_match["id"]

        if workflow_id is not None:
            wf_row = cur.execute(
                "SELECT * FROM interview_workflows WHERE id = ?",
                (workflow_id,),
            ).fetchone()
            if not wf_row:
                raise LookupError(f"Interview workflow ID {workflow_id} not found.")
            if wf_row["status"] != "active":
                raise ValueError("Selected interview workflow is inactive. Activate it before initializing.")
            if resolved_jm_id and wf_row["job_master_id"] and wf_row["job_master_id"] != resolved_jm_id:
                raise ValueError("Selected workflow belongs to a different job than the shortlisted candidate.")
        else:
            wf_row = None
            if resolved_jm_id is not None:
                wf_row = cur.execute(
                    """
                    SELECT w.*
                      FROM interview_workflows w
                      JOIN job_workflow_assignments jwa ON jwa.workflow_id = w.id
                     WHERE jwa.job_master_id = ? AND jwa.is_active = 1 AND w.status = 'active'
                     ORDER BY jwa.id DESC LIMIT 1
                    """,
                    (resolved_jm_id,),
                ).fetchone()
            if not wf_row:
                raise ValueError(
                    f"No active interview workflow is configured for '{resolved_job_title or 'this job'}'. "
                    "Create and activate one in Interview Workflow first."
                )

        if not wf_row["current_version_id"]:
            raise ValueError("Configured workflow has no saved version.")

        cur.execute(
            """
            INSERT INTO candidate_interview_processes (
                candidate_id, shortlist_id, job_id, job_master_id, job_title_snapshot,
                workflow_id, workflow_version_id, workflow_version_number, workflow_name_snapshot,
                status, notes, initiated_by, initiated_by_name, updated_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Initialized', ?, ?, ?, ?)
            """,
            (
                candidate_id,
                sl_row["id"],
                job_id,
                resolved_jm_id,
                resolved_job_title,
                wf_row["id"],
                wf_row["current_version_id"],
                wf_row["current_version_number"],
                wf_row["name"],
                (notes or "").strip(),
                uid,
                actor_name or uid,
                uid,
            ),
        )
        process_id = cur.lastrowid

        # Seed per-round interview assignment instances for this workflow version
        wf_rounds = cur.execute(
            """
            SELECT id, sequence_order, round_name, interview_type,
                   allow_multiple_interviewers, duration_minutes
              FROM workflow_rounds
             WHERE workflow_version_id = ?
               AND COALESCE(is_candidate_specific_additional, 0) = 0
             ORDER BY sequence_order ASC, id ASC
            """,
            (wf_row["current_version_id"],),
        ).fetchall()
        for wr in wf_rounds:
            cur.execute(
                """
                INSERT INTO candidate_interview_rounds (
                    process_id, candidate_id, job_id, job_master_id,
                    workflow_id, workflow_version_id, workflow_round_id,
                    sequence_order, round_name, interview_type,
                    allow_multiple_interviewers, default_duration_minutes,
                    duration_minutes, status, created_by, updated_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Not Assigned', ?, ?)
                """,
                (
                    process_id,
                    candidate_id,
                    job_id,
                    resolved_jm_id,
                    wf_row["id"],
                    wf_row["current_version_id"],
                    wr["id"],
                    wr["sequence_order"],
                    wr["round_name"],
                    wr["interview_type"],
                    wr["allow_multiple_interviewers"],
                    wr["duration_minutes"],
                    wr["duration_minutes"],
                    uid,
                    uid,
                ),
            )

        if sl_row["status"] != "Moved to Interview":
            prev_status = sl_row["status"]
            cur.execute(
                """
                UPDATE shortlists
                   SET status = 'Moved to Interview',
                       updated_by = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (uid, sl_row["id"]),
            )
            _log_shortlist_history(
                cur,
                shortlist_id=sl_row["id"],
                candidate_id=candidate_id,
                job_id=job_id,
                action="status_changed",
                from_status=prev_status,
                to_status="Moved to Interview",
                notes=f"Interview process initialized using {wf_row['name']} (v{wf_row['current_version_number']})",
                reason="Interview workflow initiated",
                changed_by=uid,
                changed_by_name=actor_name or uid,
            )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    conn2 = get_db_connection()
    proc_row = conn2.execute(
        """
        SELECT cip.*, w.current_version_number AS latest_workflow_version_number, w.status AS workflow_current_status
          FROM candidate_interview_processes cip
          LEFT JOIN interview_workflows w ON w.id = cip.workflow_id
         WHERE cip.id = ?
        """,
        (process_id,),
    ).fetchone()
    proc = _hydrate_process_row(conn2, proc_row)
    conn2.close()
    return proc or {}


def attach_shortlist_workflow_context(shortlists: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Enrich shortlist items with initialized candidate_interview_processes & job active workflows."""
    if not shortlists:
        return shortlists

    cand_ids = sorted({int(s["candidate_id"]) for s in shortlists if s.get("candidate_id")})
    conn = get_db_connection()

    proc_map: Dict[tuple[int, int], Dict[str, Any]] = {}
    if cand_ids:
        placeholders = ",".join("?" for _ in cand_ids)
        rows = conn.execute(
            f"""
            SELECT cip.*,
                   (SELECT COUNT(*) FROM workflow_rounds wr WHERE wr.workflow_version_id = cip.workflow_version_id AND COALESCE(wr.is_candidate_specific_additional, 0) = 0) AS round_count
              FROM candidate_interview_processes cip
             WHERE cip.candidate_id IN ({placeholders})
            """,
            cand_ids,
        ).fetchall()
        for r in rows:
            d = dict(r)
            proc_map[(int(d["candidate_id"]), int(d["job_id"]))] = d

    active_by_jm: Dict[int, Dict[str, Any]] = {}
    active_by_title: Dict[str, Dict[str, Any]] = {}
    wf_rows = conn.execute(
        """
        SELECT w.id, w.name, w.current_version_number, w.current_version_id,
               jwa.job_master_id, jm.job_title,
               (SELECT COUNT(*) FROM workflow_rounds wr WHERE wr.workflow_version_id = w.current_version_id AND COALESCE(wr.is_candidate_specific_additional, 0) = 0) AS round_count
          FROM job_workflow_assignments jwa
          JOIN interview_workflows w ON w.id = jwa.workflow_id
          JOIN job_masters jm ON jm.id = jwa.job_master_id
         WHERE jwa.is_active = 1 AND w.status = 'active'
        """
    ).fetchall()
    for wr in wf_rows:
        info = dict(wr)
        if info.get("job_master_id"):
            active_by_jm[int(info["job_master_id"])] = info
        if info.get("job_title"):
            active_by_title[info["job_title"].strip().lower()] = info
    conn.close()

    for item in shortlists:
        key = (int(item["candidate_id"]), int(item["job_id"]))
        item["interview_process"] = proc_map.get(key)
        jm_id = item.get("job_master_id")
        jt = (item.get("job_title") or "").strip().lower()
        item["job_active_workflow"] = (
            active_by_jm.get(int(jm_id)) if jm_id else None
        ) or active_by_title.get(jt)
    return shortlists


# ----------------------------------------------------------------------------
# Interview Assignment, Scheduling, Conflict Detection & Notifications (Part 4)
# ----------------------------------------------------------------------------

INTERVIEW_ROUND_STATUSES = (
    "Not Assigned",
    "Assigned",
    "Scheduled",
    "Rescheduled",
    "Cancelled",
    "In Progress",
    "Completed",
)

INTERVIEW_MODES = ("Online", "In-person", "Telephone")

COMMON_TIMEZONES = (
    "UTC",
    "Asia/Kolkata",
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "Europe/London",
    "Europe/Berlin",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Australia/Sydney",
)

_ACTIVE_OCCUPYING_STATUSES = ("Scheduled", "Rescheduled", "In Progress")


def normalize_interview_mode(value: Optional[str]) -> str:
    raw = (value or "").strip()
    if not raw:
        raise ValueError("Interview mode is required (Online, In-person, or Telephone).")
    lookup = {m.lower(): m for m in INTERVIEW_MODES}
    matched = lookup.get(raw.lower())
    if not matched:
        raise ValueError(f"Invalid interview mode '{value}'. Must be one of: {', '.join(INTERVIEW_MODES)}.")
    return matched


def parse_schedule_window_utc(
    *,
    interview_date: str,
    start_time: str,
    end_time: Optional[str] = None,
    duration_minutes: Optional[int] = None,
    timezone_name: str = "UTC",
) -> Dict[str, Any]:
    """Validate local date/time/duration/timezone and compute exact UTC start/end timestamps."""
    clean_date = (interview_date or "").strip()
    clean_start = (start_time or "").strip()
    clean_tz = (timezone_name or "UTC").strip() or "UTC"

    try:
        tz = ZoneInfo(clean_tz)
    except (ZoneInfoNotFoundError, KeyError, ValueError) as exc:
        raise ValueError(f"Invalid timezone '{timezone_name}'. Provide a valid IANA time zone (e.g., Asia/Kolkata, America/New_York, UTC).") from exc

    try:
        date_obj = datetime.strptime(clean_date, "%Y-%m-%d").date()
    except ValueError as exc:
        raise ValueError("Interview date must use YYYY-MM-DD format.") from exc

    try:
        start_time_obj = datetime.strptime(clean_start, "%H:%M").time()
    except ValueError as exc:
        raise ValueError("Start time must use 24-hour HH:MM format.") from exc

    start_local = datetime(
        date_obj.year,
        date_obj.month,
        date_obj.day,
        start_time_obj.hour,
        start_time_obj.minute,
        tzinfo=tz,
    )

    clean_end = (end_time or "").strip()
    if duration_minutes is not None:
        try:
            dur = int(duration_minutes)
        except (TypeError, ValueError) as exc:
            raise ValueError("Duration must be a valid integer number of minutes.") from exc
        if dur < 5 or dur > 480:
            raise ValueError("Duration must be between 5 and 480 minutes.")
        end_local = start_local + timedelta(minutes=dur)
        if clean_end:
            try:
                explicit_end_t = datetime.strptime(clean_end, "%H:%M").time()
                explicit_end_local = datetime(
                    date_obj.year,
                    date_obj.month,
                    date_obj.day,
                    explicit_end_t.hour,
                    explicit_end_t.minute,
                    tzinfo=tz,
                )
                if explicit_end_local <= start_local:
                    raise ValueError("End time must be after start time.")
                diff_mins = int((explicit_end_local - start_local).total_seconds() // 60)
                if diff_mins != dur:
                    end_local = explicit_end_local
                    dur = diff_mins
            except ValueError as exc:
                if "End time must be after start time" in str(exc):
                    raise
                raise ValueError("End time must use 24-hour HH:MM format.") from exc
    elif clean_end:
        try:
            end_time_obj = datetime.strptime(clean_end, "%H:%M").time()
        except ValueError as exc:
            raise ValueError("End time must use 24-hour HH:MM format.") from exc
        end_local = datetime(
            date_obj.year,
            date_obj.month,
            date_obj.day,
            end_time_obj.hour,
            end_time_obj.minute,
            tzinfo=tz,
        )
        if end_local <= start_local:
            raise ValueError("End time must be after start time.")
        dur = int((end_local - start_local).total_seconds() // 60)
        if dur < 5 or dur > 480:
            raise ValueError("Duration must be between 5 and 480 minutes.")
    else:
        dur = 45
        end_local = start_local + timedelta(minutes=dur)

    start_utc_dt = start_local.astimezone(timezone.utc)
    end_utc_dt = end_local.astimezone(timezone.utc)

    return {
        "interview_date": start_local.strftime("%Y-%m-%d"),
        "start_time": start_local.strftime("%H:%M"),
        "end_time": end_local.strftime("%H:%M"),
        "duration_minutes": dur,
        "timezone": clean_tz,
        "start_utc": start_utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "end_utc": end_utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def _find_schedule_conflicts_tx(
    cur: sqlite3.Cursor,
    *,
    interview_round_id: int,
    candidate_id: int,
    interviewer_user_ids: List[str],
    start_utc: str,
    end_utc: str,
) -> Dict[str, Any]:
    """Detect overlapping confirmed schedules for any assigned interviewer OR the candidate."""
    interviewer_conflicts: List[Dict[str, Any]] = []
    candidate_conflicts: List[Dict[str, Any]] = []

    if interviewer_user_ids:
        placeholders = ",".join("?" for _ in interviewer_user_ids)
        rows = cur.execute(
            f"""
            SELECT cir.id AS interview_round_id,
                   cir.candidate_id,
                   c.name AS candidate_name,
                   COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title,
                   cir.round_name,
                   cir.sequence_order,
                   cir.status,
                   cir.interview_date,
                   cir.start_time,
                   cir.end_time,
                   cir.timezone,
                   cir.start_utc,
                   cir.end_utc,
                   iri.interviewer_user_id,
                   iri.interviewer_name,
                   iri.interviewer_email
              FROM interview_round_interviewers iri
              JOIN candidate_interview_rounds cir ON cir.id = iri.interview_round_id
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE iri.interviewer_user_id IN ({placeholders})
               AND cir.id != ?
               AND cir.status IN ('Scheduled', 'Rescheduled', 'In Progress')
               AND cir.start_utc IS NOT NULL
               AND cir.end_utc IS NOT NULL
               AND cir.start_utc < ?
               AND cir.end_utc > ?
            """,
            (*interviewer_user_ids, interview_round_id, end_utc, start_utc),
        ).fetchall()
        interviewer_conflicts = [dict(r) for r in rows]

    cand_rows = cur.execute(
        """
        SELECT cir.id AS interview_round_id,
               cir.candidate_id,
               c.name AS candidate_name,
               COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title,
               cir.round_name,
               cir.sequence_order,
               cir.status,
               cir.interview_date,
               cir.start_time,
               cir.end_time,
               cir.timezone,
               cir.start_utc,
               cir.end_utc
          FROM candidate_interview_rounds cir
          JOIN candidates c ON c.id = cir.candidate_id
          LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
          LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
         WHERE cir.candidate_id = ?
           AND cir.id != ?
           AND cir.status IN ('Scheduled', 'Rescheduled', 'In Progress')
           AND cir.start_utc IS NOT NULL
           AND cir.end_utc IS NOT NULL
           AND cir.start_utc < ?
           AND cir.end_utc > ?
        """,
        (candidate_id, interview_round_id, end_utc, start_utc),
    ).fetchall()
    candidate_conflicts = [dict(r) for r in cand_rows]

    messages: List[str] = []
    for ic in interviewer_conflicts:
        who = ic.get("interviewer_name") or ic.get("interviewer_email") or ic.get("interviewer_user_id")
        messages.append(
            f"Interviewer conflict: {who} already has '{ic['round_name']}' for {ic['candidate_name']} "
            f"({ic['interview_date']} {ic['start_time']}–{ic['end_time']} {ic['timezone']})."
        )
    for cc in candidate_conflicts:
        messages.append(
            f"Candidate conflict: {cc['candidate_name']} already has '{cc['round_name']}' "
            f"({cc['interview_date']} {cc['start_time']}–{cc['end_time']} {cc['timezone']})."
        )

    return {
        "has_conflicts": bool(interviewer_conflicts or candidate_conflicts),
        "interviewer_conflicts": interviewer_conflicts,
        "candidate_conflicts": candidate_conflicts,
        "messages": messages,
    }


NOTIFICATION_CATEGORIES: Tuple[str, ...] = (
    "Recruitment",
    "Interview",
    "Feedback",
    "Approval",
    "Final Hiring",
    "Assistant",
)

NOTIFICATION_PRIORITIES: Tuple[str, ...] = ("Critical", "High", "Medium", "Low")

_NOTIFICATION_EVENT_META: Dict[str, Tuple[str, str, str, str, bool, bool]] = {
    # event_type -> (category, priority, action_screen, action_label, is_reminder, action_required)
    "screening_completed": ("Recruitment", "Medium", "candidates", "View Candidate", False, False),
    "candidate_shortlisted": ("Recruitment", "Medium", "shortlist", "View Shortlist", False, False),
    "job_created": ("Recruitment", "Low", "jobs", "View Job Master", False, False),
    "job_updated": ("Recruitment", "Low", "jobs", "View Job Master", False, False),
    "workflow_updated": ("Recruitment", "Medium", "workflows", "View Workflows", False, False),
    "new_assignment": ("Interview", "High", "my-interviews", "Open Interview", False, True),
    "interview_assigned": ("Interview", "High", "my-interviews", "Open Interview", False, True),
    "interviewer_changed": ("Interview", "High", "my-interviews", "Open Interview", False, True),
    "interview_scheduled": ("Interview", "High", "my-interviews", "Open Schedule", False, True),
    "interview_rescheduled": ("Interview", "High", "my-interviews", "View Updated Time", False, True),
    "interview_cancelled": ("Interview", "High", "assignments", "View Assignments", False, False),
    "interview_completed": ("Interview", "Medium", "my-interviews", "Submit Feedback", False, True),
    "interview_approaching": ("Interview", "High", "my-interviews", "Join Interview", True, True),
    "interview_starting_soon": ("Interview", "Critical", "my-interviews", "Start Interview", True, True),
    "feedback_pending": ("Feedback", "High", "my-interviews", "Submit Feedback", True, True),
    "feedback_overdue": ("Feedback", "Critical", "my-interviews", "Submit Feedback", True, True),
    "feedback_submitted": ("Feedback", "Medium", "feedback-review", "Review Feedback", False, True),
    "feedback_resubmitted": ("Feedback", "High", "feedback-review", "Review Revision", False, True),
    "feedback_revision_requested": ("Feedback", "High", "my-interviews", "Revise Feedback", False, True),
    "feedback_revision_submitted": ("Feedback", "High", "feedback-review", "Review Revision", False, True),
    "feedback_approved": ("Approval", "Medium", "approvals", "View Approval", False, False),
    "feedback_rejected": ("Approval", "High", "approvals", "View Rejection", False, True),
    "approval_pending": ("Approval", "High", "approvals", "Review & Approve", True, True),
    "approval_reminder": ("Approval", "High", "approvals", "Review & Approve", True, True),
    "approval_assigned": ("Approval", "High", "approvals", "Review & Approve", False, True),
    "approval_changes_requested": ("Approval", "High", "my-interviews", "Update Feedback", False, True),
    "approval_hold": ("Approval", "Medium", "approvals", "View Held Approval", False, True),
    "approval_resumed": ("Approval", "High", "approvals", "Resume Review", False, True),
    "hr_action_required": ("Approval", "Critical", "approvals", "Take Action", True, True),
    "candidate_progressed": ("Interview", "Medium", "assignments", "Schedule Next Round", False, True),
    "final_review_ready": ("Final Hiring", "High", "final-review", "Open Final Review", False, True),
    "final_review_assigned": ("Final Hiring", "High", "final-review", "Open Final Review", False, True),
    "final_approval_pending": ("Final Hiring", "High", "final-review", "Complete Decision", True, True),
    "final_review_on_hold": ("Final Hiring", "Medium", "final-review", "Review Hold", True, True),
    "final_decision_recorded": ("Final Hiring", "High", "final-review", "View Decision", False, False),
    "final_decision_selected": ("Final Hiring", "High", "final-review", "View Selection", False, False),
    "final_decision_rejected": ("Final Hiring", "Medium", "final-review", "View Decision", False, False),
    "final_decision_talent_pool": ("Final Hiring", "Medium", "final-review", "View Talent Pool", False, False),
    "candidate_ready_for_final_review": ("Final Hiring", "High", "final-review", "Open Final Review", False, True),
    "candidate_selected": ("Final Hiring", "High", "final-review", "View Selection", False, False),
    "candidate_rejected": ("Final Hiring", "Medium", "final-review", "View Decision", False, False),
    "candidate_talent_pool": ("Final Hiring", "Medium", "final-review", "View Talent Pool", False, False),
    "additional_interview_requested": ("Interview", "High", "assignments", "Schedule Additional Round", False, True),
    "assistant_high_priority": ("Assistant", "High", "assistant", "Review Alert", False, True),
    "assistant_action_confirmed": ("Assistant", "Medium", "assistant", "View Action Log", False, False),
    "agent_task_failed": ("Assistant", "Critical", "assistant", "Inspect Agent Log", False, True),
}

_CATEGORY_COL_MAP: Dict[str, str] = {
    "Recruitment": "recruitment_enabled",
    "Interview": "interview_enabled",
    "Feedback": "feedback_enabled",
    "Approval": "approval_enabled",
    "Final Hiring": "final_hiring_enabled",
    "Assistant": "assistant_enabled",
}


def _default_user_notif_prefs(user_id: str) -> Dict[str, Any]:
    return {
        "user_id": user_id,
        "recruitment_enabled": True,
        "interview_enabled": True,
        "feedback_enabled": True,
        "approval_enabled": True,
        "final_hiring_enabled": True,
        "assistant_enabled": True,
        "category_toggles": {cat: True for cat in NOTIFICATION_CATEGORIES},
        "mandatory_categories": ["Approval", "Final Hiring"],
        "in_app_enabled": True,
        "in_app_reminders_enabled": True,
        "reminder_enabled": True,
        "browser_push_enabled": False,
        "interview_reminder_minutes": [1440, 120, 30, 15],
        "feedback_reminder_hours": 12,
        "feedback_overdue_hours": 12,
        "approval_reminder_hours": 24,
        "approval_pending_hours": 24,
        "quiet_hours_enabled": False,
        "quiet_hours_start": "22:00",
        "quiet_hours_end": "08:00",
        "timezone": "UTC",
        "daily_summary_enabled": True,
        "last_daily_summary_date": "",
    }


def _get_org_mandatory_categories_tx(cur: sqlite3.Cursor) -> List[str]:
    row = cur.execute("SELECT mandatory_categories_json FROM notification_rules WHERE id = 1").fetchone()
    if not row:
        return ["Approval", "Final Hiring"]
    raw = _safe_json_loads(row["mandatory_categories_json"], ["Approval", "Final Hiring"])
    return [c for c in raw if c in NOTIFICATION_CATEGORIES]


def _get_user_prefs_tx(cur: sqlite3.Cursor, user_id: str) -> Dict[str, Any]:
    uid = (user_id or "").strip()
    out = _default_user_notif_prefs(uid)
    mandatory = _get_org_mandatory_categories_tx(cur)
    out["mandatory_categories"] = mandatory

    row = cur.execute("SELECT * FROM notification_preferences WHERE user_id = ?", (uid,)).fetchone()
    if row:
        intervals = _safe_json_loads(row["interview_reminder_minutes_json"], [1440, 120, 30, 15])
        if not isinstance(intervals, list) or not intervals:
            intervals = [1440, 120, 30, 15]
        out.update(
            {
                "recruitment_enabled": bool(row["recruitment_enabled"]),
                "interview_enabled": bool(row["interview_enabled"]),
                "feedback_enabled": bool(row["feedback_enabled"]),
                "approval_enabled": bool(row["approval_enabled"]),
                "final_hiring_enabled": bool(row["final_hiring_enabled"]),
                "assistant_enabled": bool(row["assistant_enabled"]),
                "in_app_enabled": bool(row["in_app_enabled"]),
                "in_app_reminders_enabled": bool(row["in_app_reminders_enabled"]),
                "reminder_enabled": bool(row["in_app_reminders_enabled"]),
                "browser_push_enabled": bool(row["browser_push_enabled"]),
                "interview_reminder_minutes": [int(x) for x in intervals if int(x) > 0],
                "feedback_reminder_hours": int(row["feedback_reminder_hours"] or 12),
                "feedback_overdue_hours": int(row["feedback_reminder_hours"] or 12),
                "approval_reminder_hours": int(row["approval_reminder_hours"] or 24),
                "approval_pending_hours": int(row["approval_reminder_hours"] or 24),
                "quiet_hours_enabled": bool(row["quiet_hours_enabled"]),
                "quiet_hours_start": row["quiet_hours_start"] or "22:00",
                "quiet_hours_end": row["quiet_hours_end"] or "08:00",
                "timezone": row["timezone"] or "UTC",
                "daily_summary_enabled": bool(row["daily_summary_enabled"]),
                "last_daily_summary_date": row["last_daily_summary_date"] or "",
            }
        )

    for cat in mandatory:
        col = _CATEGORY_COL_MAP.get(cat)
        if col:
            out[col] = True

    out["category_toggles"] = {
        cat: bool(out.get(_CATEGORY_COL_MAP[cat], True)) for cat in NOTIFICATION_CATEGORIES
    }
    return out


def _is_within_quiet_hours(prefs: Dict[str, Any], now_utc: Optional[datetime] = None) -> bool:
    if not prefs.get("quiet_hours_enabled"):
        return False
    start_s = str(prefs.get("quiet_hours_start") or "").strip()
    end_s = str(prefs.get("quiet_hours_end") or "").strip()
    if len(start_s) != 5 or len(end_s) != 5 or ":" not in start_s or ":" not in end_s:
        return False
    try:
        sh, sm = int(start_s[:2]), int(start_s[3:5])
        eh, em = int(end_s[:2]), int(end_s[3:5])
        tz = ZoneInfo(prefs.get("timezone") or "UTC")
    except (ValueError, ZoneInfoNotFoundError):
        return False
    ref = now_utc or datetime.now(timezone.utc)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=timezone.utc)
    local_dt = ref.astimezone(tz)
    cur_mins = local_dt.hour * 60 + local_dt.minute
    start_mins = sh * 60 + sm
    end_mins = eh * 60 + em
    if start_mins == end_mins:
        return False
    if start_mins < end_mins:
        return start_mins <= cur_mins < end_mins
    return cur_mins >= start_mins or cur_mins < end_mins


def _format_in_user_tz(raw_ts: Optional[str], tz_name: str) -> str:
    if not raw_ts:
        return ""
    s = str(raw_ts).strip()
    dt = None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            dt = datetime.strptime(s[:19], fmt).replace(tzinfo=timezone.utc)
            break
        except ValueError:
            continue
    if dt is None:
        try:
            parsed = datetime.fromisoformat(s.replace("Z", "+00:00"))
            dt = parsed.astimezone(timezone.utc) if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
        except ValueError:
            return s
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("UTC")
    local_dt = dt.astimezone(tz)
    return local_dt.strftime("%Y-%m-%d %H:%M %Z")


def _sync_interview_round_reminders_tx(
    cur: sqlite3.Cursor,
    *,
    round_instance_id: int,
    candidate_id: int,
    candidate_name: str,
    round_name: str,
    job_title: str,
    start_utc_str: Optional[str],
    interviewer_user_ids: List[str],
    clear_only: bool = False,
) -> None:
    cur.execute(
        """
        UPDATE scheduled_reminders
           SET status = 'Cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE interview_round_id = ? AND status = 'Pending'
        """,
        (round_instance_id,),
    )
    if clear_only or not start_utc_str:
        return
    start_dt = None
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            start_dt = datetime.strptime(start_utc_str[:19], fmt).replace(tzinfo=timezone.utc)
            break
        except ValueError:
            continue
    if start_dt is None:
        return

    rule_row = cur.execute("SELECT interview_intervals_json FROM notification_rules WHERE id = 1").fetchone()
    org_intervals = _safe_json_loads(rule_row["interview_intervals_json"], [1440, 120, 30, 15]) if rule_row else [1440, 120, 30, 15]
    now_dt = datetime.now(timezone.utc)

    for uid in sorted({str(u).strip() for u in (interviewer_user_ids or []) if str(u or "").strip()}):
        prefs = _get_user_prefs_tx(cur, uid)
        if not prefs.get("in_app_reminders_enabled", True):
            continue
        user_intervals = prefs.get("interview_reminder_minutes") or org_intervals
        for mins in sorted({int(m) for m in user_intervals if int(m) > 0}, reverse=True):
            due_dt = start_dt - timedelta(minutes=mins)
            if due_dt <= now_dt - timedelta(minutes=5):
                continue
            due_iso = due_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
            label = f"{mins // 60}h" if mins >= 60 and mins % 60 == 0 else f"{mins}m"
            idem = f"iv_rem:{round_instance_id}:{uid}:{mins}:{due_iso}"
            cur.execute(
                """
                INSERT INTO scheduled_reminders (
                    user_id, candidate_id, interview_round_id, reminder_type, event_type,
                    title, message, category, priority, action_screen, action_label,
                    related_entity_type, related_entity_id, scheduled_for_utc, status,
                    idempotency_key
                ) VALUES (?, ?, ?, ?, 'interview_approaching', ?, ?, 'Interview', ?, 'my-interviews', 'Join Interview', 'interview_round', ?, ?, 'Pending', ?)
                """,
                (
                    uid,
                    candidate_id,
                    round_instance_id,
                    f"interview_{label}",
                    f"Interview in {label}: {candidate_name}",
                    f"{round_name} ({job_title}) starts at {start_dt.strftime('%Y-%m-%d %H:%M UTC')}.",
                    "Critical" if mins <= 15 else "High",
                    round_instance_id,
                    due_iso,
                    idem,
                ),
            )


def _safe_trigger_workflow_email_tx(cur: sqlite3.Cursor, **kwargs) -> None:
    """Trigger Part 11 Development-Mode email outbox generation without failing parent workflow transactions."""
    try:
        import email_service

        email_service.trigger_workflow_email_tx(cur, **kwargs)
    except Exception:
        pass


def _safe_log_audit_tx(cur: sqlite3.Cursor, **kwargs) -> None:
    """Append an immutable audit log record without failing parent transactions."""
    try:
        import audit_timeline_service

        audit_timeline_service.append_audit_log_tx(cur, **kwargs)
    except Exception:
        pass


def _safe_log_timeline_tx(cur: sqlite3.Cursor, **kwargs) -> None:
    """Append a deduplicated candidate timeline event without failing parent transactions."""
    try:
        import audit_timeline_service

        audit_timeline_service.append_timeline_event_tx(cur, **kwargs)
    except Exception:
        pass


def _create_notifications_tx(
    cur: sqlite3.Cursor,
    *,
    event_type: str,
    title: str,
    message: str,
    candidate_id: Optional[int],
    interview_round_id: Optional[int],
    interviewer_user_ids: List[str],
    actor_user_id: str,
    include_hr: bool = True,
    include_actor: bool = True,
    deduplicate_unread: bool = False,
    category: Optional[str] = None,
    priority: Optional[str] = None,
    action_screen: Optional[str] = None,
    action_label: Optional[str] = None,
    is_reminder: Optional[bool] = None,
    action_required: Optional[bool] = None,
    related_entity_type: Optional[str] = None,
    related_entity_id: Optional[int] = None,
    idempotency_key: Optional[str] = None,
    now_utc: Optional[datetime] = None,
) -> None:
    """Create category/priority/preference/quiet-hours-aware notifications with delivery audit logs."""
    meta = _NOTIFICATION_EVENT_META.get(
        event_type,
        ("Recruitment", "Medium", "notifications", "Open", False, False),
    )
    eff_category = category if category in NOTIFICATION_CATEGORIES else meta[0]
    eff_priority = priority if priority in NOTIFICATION_PRIORITIES else meta[1]
    eff_screen = action_screen or meta[2]
    eff_label = action_label or meta[3]
    eff_is_rem = 1 if (meta[4] if is_reminder is None else is_reminder) else 0
    eff_action_req = 1 if (meta[5] if action_required is None else action_required) else 0
    eff_rel_type = related_entity_type or (
        "interview_round" if interview_round_id else ("candidate" if candidate_id else "")
    )
    eff_rel_id = related_entity_id if related_entity_id is not None else (interview_round_id or candidate_id)
    eff_idem = (idempotency_key or "").strip()

    recipients = set()
    for uid in interviewer_user_ids or []:
        if uid and str(uid).strip():
            recipients.add(str(uid).strip())

    if include_hr:
        hr_rows = cur.execute(
            """
            SELECT supabase_user_id FROM app_users
             WHERE is_active = 1
               AND role IN ('super_admin', 'admin')
               AND supabase_user_id IS NOT NULL
               AND TRIM(supabase_user_id) != ''
            """
        ).fetchall()
        for hr in hr_rows:
            recipients.add(hr["supabase_user_id"].strip())

    if include_actor and actor_user_id and str(actor_user_id).strip() and str(actor_user_id).strip() not in ("system", "scheduler"):
        recipients.add(str(actor_user_id).strip())

    for recipient_uid in sorted(recipients):
        if deduplicate_unread:
            dup = cur.execute(
                """
                SELECT 1 FROM notifications
                 WHERE user_id = ?
                   AND event_type = ?
                   AND COALESCE(interview_round_id, 0) = COALESCE(?, 0)
                   AND is_read = 0
                 LIMIT 1
                """,
                (recipient_uid, event_type, interview_round_id),
            ).fetchone()
            if dup:
                continue

        if eff_idem:
            dup_idem = cur.execute(
                "SELECT 1 FROM notifications WHERE user_id = ? AND idempotency_key = ? LIMIT 1",
                (recipient_uid, eff_idem),
            ).fetchone()
            if dup_idem:
                continue

        prefs = _get_user_prefs_tx(cur, recipient_uid)
        mandatory_cats = prefs.get("mandatory_categories") or ["Approval", "Final Hiring"]
        is_mandatory = eff_category in mandatory_cats or eff_priority == "Critical"
        cat_col = _CATEGORY_COL_MAP.get(eff_category, "recruitment_enabled")
        if not is_mandatory:
            if not prefs.get("in_app_enabled", True) or not prefs.get(cat_col, True):
                cur.execute(
                    """
                    INSERT INTO notification_delivery_logs (
                        notification_id, user_id, event_type, channel, delivery_status, error_details
                    ) VALUES (NULL, ?, ?, 'in_app', 'Skipped_Preference', ?)
                    """,
                    (recipient_uid, event_type, f"User disabled category {eff_category}."),
                )
                continue

        deferred_quiet = (eff_priority != "Critical") and _is_within_quiet_hours(prefs, now_utc=now_utc)

        cur.execute(
            """
            INSERT INTO notifications (
                user_id, event_type, title, message, candidate_id, interview_round_id, is_read, created_by,
                category, priority, related_entity_type, related_entity_id,
                action_screen, action_label, is_reminder, action_required, idempotency_key
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                recipient_uid,
                event_type,
                title,
                message,
                candidate_id,
                interview_round_id,
                actor_user_id or "system",
                eff_category,
                eff_priority,
                eff_rel_type,
                eff_rel_id,
                eff_screen,
                eff_label,
                eff_is_rem,
                eff_action_req,
                eff_idem,
            ),
        )
        notif_id = cur.lastrowid
        cur.execute(
            """
            INSERT INTO notification_delivery_logs (
                notification_id, user_id, event_type, channel, delivery_status, error_details
            ) VALUES (?, ?, ?, 'in_app', ?, ?)
            """,
            (
                notif_id,
                recipient_uid,
                event_type,
                "Deferred_Quiet_Hours" if deferred_quiet else "Sent",
                "Delivered in-app during quiet hours (push/alert deferred)." if deferred_quiet else "",
            ),
        )


def _log_schedule_history_tx(
    cur: sqlite3.Cursor,
    *,
    interview_round_id: int,
    process_id: int,
    candidate_id: int,
    action: str,
    previous_status: Optional[str] = None,
    new_status: Optional[str] = None,
    previous_date: Optional[str] = None,
    previous_start_time: Optional[str] = None,
    previous_end_time: Optional[str] = None,
    previous_timezone: Optional[str] = None,
    new_date: Optional[str] = None,
    new_start_time: Optional[str] = None,
    new_end_time: Optional[str] = None,
    new_timezone: Optional[str] = None,
    previous_interviewers: Optional[List[Dict[str, Any]]] = None,
    new_interviewers: Optional[List[Dict[str, Any]]] = None,
    previous_mode: Optional[str] = None,
    new_mode: Optional[str] = None,
    previous_location: str = "",
    new_location: str = "",
    reason: str = "",
    details: str = "",
    changed_by: str,
    changed_by_name: str,
) -> None:
    cur.execute(
        """
        INSERT INTO interview_schedule_history (
            interview_round_id, process_id, candidate_id, action,
            previous_status, new_status,
            previous_date, previous_start_time, previous_end_time, previous_timezone,
            new_date, new_start_time, new_end_time, new_timezone,
            previous_interviewers_json, new_interviewers_json,
            previous_mode, new_mode, previous_location, new_location,
            reason, details, changed_by, changed_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            interview_round_id,
            process_id,
            candidate_id,
            action,
            previous_status,
            new_status,
            previous_date,
            previous_start_time,
            previous_end_time,
            previous_timezone,
            new_date,
            new_start_time,
            new_end_time,
            new_timezone,
            json.dumps(previous_interviewers or []),
            json.dumps(new_interviewers or []),
            previous_mode,
            new_mode,
            previous_location or "",
            new_location or "",
            reason or "",
            details or "",
            changed_by,
            changed_by_name or changed_by,
        ),
    )
    _safe_log_audit_tx(
        cur,
        action=f"interview_{action}",
        category="Interview Workflow",
        entity_type="interview_round",
        entity_id=interview_round_id,
        actor_user_id=changed_by,
        actor_name=changed_by_name or changed_by,
        candidate_id=candidate_id,
        previous_value=previous_status,
        new_value=new_status,
        reason=reason or details or "",
        source="User",
    )


def _fetch_round_interviewers_map(
    conn: sqlite3.Connection,
    round_ids: List[int],
) -> Dict[int, List[Dict[str, Any]]]:
    if not round_ids:
        return {}
    placeholders = ",".join("?" for _ in round_ids)
    rows = conn.execute(
        f"""
        SELECT iri.*, u.role AS interviewer_role
          FROM interview_round_interviewers iri
          LEFT JOIN app_users u ON u.supabase_user_id = iri.interviewer_user_id
         WHERE iri.interview_round_id IN ({placeholders})
         ORDER BY iri.is_primary DESC, iri.id ASC
        """,
        round_ids,
    ).fetchall()
    grouped: Dict[int, List[Dict[str, Any]]] = {rid: [] for rid in round_ids}
    for r in rows:
        d = dict(r)
        d["is_primary"] = bool(d.get("is_primary", 1))
        grouped.setdefault(int(d["interview_round_id"]), []).append(d)
    return grouped


def _decode_history_row(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    for k in ("previous_interviewers", "new_interviewers"):
        raw = d.pop(f"{k}_json", None)
        try:
            d[k] = json.loads(raw) if raw else []
        except (TypeError, ValueError):
            d[k] = []
    return d


def get_round_schedule_history(round_instance_id: int) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    rows = conn.execute(
        "SELECT * FROM interview_schedule_history WHERE interview_round_id = ? ORDER BY id DESC",
        (round_instance_id,),
    ).fetchall()
    conn.close()
    return [_decode_history_row(r) for r in rows]


def _hydrate_round_instance_row(
    row: sqlite3.Row,
    interviewers: List[Dict[str, Any]],
    *,
    previous_round_status: Optional[str] = None,
) -> Dict[str, Any]:
    d = dict(row)
    d["allow_multiple_interviewers"] = bool(d.get("allow_multiple_interviewers", 0))
    d["is_mandatory"] = bool(d.get("is_mandatory", 1))
    d["approval_required"] = bool(d.get("approval_required", 1))
    d["scoring_enabled"] = bool(d.get("scoring_enabled", 0))
    d["written_feedback_mandatory"] = bool(d.get("written_feedback_mandatory", 1))
    d["decision_mandatory"] = bool(d.get("decision_mandatory", 1))
    d["interviewers"] = interviewers
    d["previous_round_status"] = previous_round_status

    raw_opts = d.pop("decision_options_json", None)
    try:
        opts = json.loads(raw_opts) if raw_opts else list(WORKFLOW_DECISION_OPTIONS)
    except (TypeError, ValueError):
        opts = list(WORKFLOW_DECISION_OPTIONS)
    d["decision_options"] = opts if isinstance(opts, list) else list(WORKFLOW_DECISION_OPTIONS)

    d["job_required_skills"] = _decode_str_list(d.pop("job_required_skills_raw", None))
    d["job_preferred_skills"] = _decode_str_list(d.pop("job_preferred_skills_raw", None))
    d["job_key_responsibilities"] = _decode_str_list(d.pop("job_key_responsibilities_raw", None))
    return d


def _enrich_round_eval_fields(item: Dict[str, Any]) -> Dict[str, Any]:
    raw_eval = item.pop("candidate_evaluation_json", None)
    eval_obj = {}
    if raw_eval:
        try:
            eval_obj = json.loads(raw_eval) or {}
        except (TypeError, ValueError):
            eval_obj = {}

    work_history = eval_obj.get("workHistory", [])
    current_company = ""
    if isinstance(work_history, list) and len(work_history) > 0 and isinstance(work_history[0], dict):
        current_company = str(work_history[0].get("company") or "").strip()

    item["fitScore"] = eval_obj.get("fitScore", 0)
    item["fitBand"] = eval_obj.get("fitBand", "Not Evaluated")
    item["candidateSummary"] = eval_obj.get("summary", "")
    item["candidateSkills"] = eval_obj.get("skills", []) if isinstance(eval_obj.get("skills"), list) else []
    item["candidateExperience"] = eval_obj.get("experience", "Not stated")
    item["candidateExperienceYears"] = eval_obj.get("experienceYears", 0)
    item["candidateLocation"] = eval_obj.get("location", "")
    item["candidateRole"] = eval_obj.get("role", "")
    item["candidateCurrentCompany"] = current_company
    item["candidateStrengths"] = eval_obj.get("strengths", []) if isinstance(eval_obj.get("strengths"), list) else []
    item["candidateGaps"] = eval_obj.get("gaps", []) if isinstance(eval_obj.get("gaps"), list) else []
    item["candidateTopStrength"] = eval_obj.get("topStrength", "")
    item["candidateMainGap"] = eval_obj.get("mainGap", "")
    item["candidateSuggestedQuestions"] = (
        eval_obj.get("suggestedQuestions", [])
        if isinstance(eval_obj.get("suggestedQuestions"), list)
        else []
    )
    return item


def _round_detail_select() -> str:
    return """
        SELECT cir.*,
               c.name AS candidate_name,
               c.email AS candidate_email,
               c.phone AS candidate_phone,
               c.filename AS candidate_filename,
               c.evaluation_json AS candidate_evaluation_json,
               c.evaluation_status AS candidate_evaluation_status,
               COALESCE(jm.job_title, cip.job_title_snapshot, c.job_title_snapshot, '') AS job_title,
               COALESCE(jm.job_description, j.description, c.job_description_snapshot, '') AS job_description,
               COALESCE(jm.department, '') AS job_department,
               COALESCE(jm.job_overview, '') AS job_overview,
               jm.min_experience AS job_min_experience,
               jm.max_experience AS job_max_experience,
               jm.required_skills AS job_required_skills_raw,
               jm.preferred_skills AS job_preferred_skills_raw,
               jm.key_responsibilities AS job_key_responsibilities_raw,
               cip.workflow_name_snapshot AS workflow_name,
               cip.workflow_version_number AS workflow_version_number,
               cip.status AS process_status,
               cip.initiated_at AS process_initiated_at,
               wr.description AS round_description,
               wr.is_mandatory AS is_mandatory,
               wr.approval_required AS approval_required,
               wr.scoring_enabled AS scoring_enabled,
               wr.min_passing_score AS min_passing_score,
               wr.min_passing_criteria AS min_passing_criteria,
               wr.written_feedback_mandatory AS written_feedback_mandatory,
               wr.decision_mandatory AS decision_mandatory,
               wr.decision_options_json AS decision_options_json,
               wr.interviewer_instructions AS interviewer_instructions
          FROM candidate_interview_rounds cir
          JOIN candidate_interview_processes cip ON cip.id = cir.process_id
          JOIN candidates c ON c.id = cir.candidate_id
          LEFT JOIN jobs j ON j.id = cir.job_id
          LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
          LEFT JOIN workflow_rounds wr ON wr.id = cir.workflow_round_id
    """


def get_interview_round_detail(
    round_instance_id: int,
    *,
    include_history: bool = True,
    viewer_user_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute(
        f"{_round_detail_select()} WHERE cir.id = ? AND c.user_id IS NOT NULL",
        (round_instance_id,),
    ).fetchone()
    if not row:
        conn.close()
        return None

    inv_map = _fetch_round_interviewers_map(conn, [round_instance_id])
    prev_row = conn.execute(
        """
        SELECT status, round_name
          FROM candidate_interview_rounds
         WHERE process_id = ? AND sequence_order < ?
         ORDER BY sequence_order DESC LIMIT 1
        """,
        (row["process_id"], row["sequence_order"]),
    ).fetchone()
    prev_status = f"{prev_row['round_name']}: {prev_row['status']}" if prev_row else None

    detail = _hydrate_round_instance_row(
        row,
        inv_map.get(round_instance_id, []),
        previous_round_status=prev_status,
    )
    _enrich_round_eval_fields(detail)

    prev_feedbacks, prev_questions = _fetch_prior_round_context_for_round(
        conn,
        int(row["process_id"]),
        int(row["sequence_order"] or 0),
    )
    detail["previous_round_feedback"] = prev_feedbacks
    detail["previous_round_questions"] = prev_questions

    if viewer_user_id:
        note_row = conn.execute(
            """
            SELECT id, notes, conduct_data_json, updated_at, created_at
              FROM interviewer_preparation_notes
             WHERE interview_round_id = ? AND author_user_id = ?
            """,
            (round_instance_id, viewer_user_id),
        ).fetchone()
        detail["my_preparation_notes"] = note_row["notes"] if note_row else ""
        detail["my_conduct_data"] = normalize_conduct_data(
            _safe_json_loads(note_row["conduct_data_json"] if note_row else None, {})
        )
        detail["my_preparation_notes_updated_at"] = note_row["updated_at"] if note_row else None
        fb_stat_row = conn.execute(
            "SELECT id, status FROM interview_feedback WHERE interview_round_id = ? AND interviewer_user_id = ?",
            (round_instance_id, viewer_user_id),
        ).fetchone()
        detail["my_feedback_id"] = fb_stat_row["id"] if fb_stat_row else None
        detail["my_feedback_status"] = fb_stat_row["status"] if fb_stat_row else "Pending"

    if include_history:
        hist_rows = conn.execute(
            "SELECT * FROM interview_schedule_history WHERE interview_round_id = ? ORDER BY id DESC",
            (round_instance_id,),
        ).fetchall()
        detail["history"] = [_decode_history_row(h) for h in hist_rows]

    conn.close()
    return detail


def is_user_assigned_to_round(round_instance_id: int, interviewer_user_id: str) -> bool:
    conn = get_db_connection()
    row = conn.execute(
        "SELECT 1 FROM interview_round_interviewers WHERE interview_round_id = ? AND interviewer_user_id = ?",
        (round_instance_id, interviewer_user_id),
    ).fetchone()
    conn.close()
    return row is not None


def list_interview_processes_with_rounds(
    *,
    q: Optional[str] = None,
    job_master_id: Optional[int] = None,
    job_title: Optional[str] = None,
    round_name: Optional[str] = None,
    interviewer_user_id: Optional[str] = None,
    status: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Dict[str, Any]:
    conn = get_db_connection()
    proc_rows = conn.execute(
        """
        SELECT cip.*,
               c.name AS candidate_name,
               c.email AS candidate_email,
               c.evaluation_json AS candidate_evaluation_json,
               COALESCE(jm.job_title, cip.job_title_snapshot, c.job_title_snapshot, '') AS job_title
          FROM candidate_interview_processes cip
          JOIN candidates c ON c.id = cip.candidate_id
          LEFT JOIN job_masters jm ON jm.id = cip.job_master_id
         WHERE c.user_id IS NOT NULL
         ORDER BY cip.id DESC
        """
    ).fetchall()

    round_rows = conn.execute(
        f"""
        {_round_detail_select()}
         WHERE c.user_id IS NOT NULL
         ORDER BY cir.process_id DESC, cir.sequence_order ASC, cir.id ASC
        """
    ).fetchall()
    round_ids = [r["id"] for r in round_rows]
    inv_map = _fetch_round_interviewers_map(conn, round_ids)
    conn.close()

    rounds_by_proc: Dict[int, List[Dict[str, Any]]] = {}
    all_rounds_flat: List[Dict[str, Any]] = []

    raw_by_proc: Dict[int, List[sqlite3.Row]] = {}
    for rr in round_rows:
        raw_by_proc.setdefault(int(rr["process_id"]), []).append(rr)

    for pid, p_rounds in raw_by_proc.items():
        prev_stat: Optional[str] = None
        hydrated_list: List[Dict[str, Any]] = []
        for rr in p_rounds:
            h = _hydrate_round_instance_row(
                rr,
                inv_map.get(int(rr["id"]), []),
                previous_round_status=prev_stat,
            )
            raw_eval = h.pop("candidate_evaluation_json", None)
            eval_obj = {}
            if raw_eval:
                try:
                    eval_obj = json.loads(raw_eval) or {}
                except (TypeError, ValueError):
                    eval_obj = {}
            h["fitScore"] = eval_obj.get("fitScore", 0)
            h["fitBand"] = eval_obj.get("fitBand", "Not Evaluated")
            hydrated_list.append(h)
            all_rounds_flat.append(h)
            prev_stat = f"{rr['round_name']}: {rr['status']}"
        rounds_by_proc[pid] = hydrated_list

    # Summary counts across all rounds in workspace before filter
    summary = {
        "total_processes": len(proc_rows),
        "total_rounds": len(all_rounds_flat),
        "not_assigned": sum(1 for r in all_rounds_flat if r["status"] == "Not Assigned"),
        "assigned": sum(1 for r in all_rounds_flat if r["status"] == "Assigned"),
        "scheduled": sum(1 for r in all_rounds_flat if r["status"] in ("Scheduled", "Rescheduled")),
        "completed": sum(1 for r in all_rounds_flat if r["status"] == "Completed"),
        "cancelled": sum(1 for r in all_rounds_flat if r["status"] == "Cancelled"),
    }

    distinct_jobs = sorted({(r.get("job_title") or "").strip() for r in all_rounds_flat if (r.get("job_title") or "").strip()})
    distinct_rounds = sorted({(r.get("round_name") or "").strip() for r in all_rounds_flat if (r.get("round_name") or "").strip()})

    def _round_matches(r: Dict[str, Any]) -> bool:
        if q and q.strip():
            needle = q.strip().lower()
            if not (
                needle in (r.get("candidate_name") or "").lower()
                or needle in (r.get("candidate_email") or "").lower()
                or needle in (r.get("job_title") or "").lower()
                or needle in (r.get("round_name") or "").lower()
            ):
                return False
        if job_master_id is not None:
            if int(r.get("job_master_id") or 0) != int(job_master_id):
                return False
        if job_title and job_title.strip() and job_title.strip().lower() != "all":
            if (r.get("job_title") or "").strip().lower() != job_title.strip().lower():
                return False
        if round_name and round_name.strip() and round_name.strip().lower() != "all":
            if (r.get("round_name") or "").strip().lower() != round_name.strip().lower():
                return False
        if interviewer_user_id and interviewer_user_id.strip() and interviewer_user_id.strip().lower() != "all":
            assigned_uids = {iv["interviewer_user_id"] for iv in (r.get("interviewers") or [])}
            if interviewer_user_id.strip() not in assigned_uids:
                return False
        if status and status.strip() and status.strip().lower() != "all":
            if (r.get("status") or "").lower() != status.strip().lower():
                return False
        if start_date and start_date.strip():
            if not r.get("interview_date") or r["interview_date"] < start_date.strip():
                return False
        if end_date and end_date.strip():
            if not r.get("interview_date") or r["interview_date"] > end_date.strip():
                return False
        return True

    processes: List[Dict[str, Any]] = []
    filtered_rounds: List[Dict[str, Any]] = []
    has_filters = job_master_id is not None or any(
        bool(v and str(v).strip() and str(v).strip().lower() != "all")
        for v in (q, job_title, round_name, interviewer_user_id, status, start_date, end_date)
    )

    for pr in proc_rows:
        pd = dict(pr)
        raw_eval = pd.pop("candidate_evaluation_json", None)
        eval_obj = {}
        if raw_eval:
            try:
                eval_obj = json.loads(raw_eval) or {}
            except (TypeError, ValueError):
                eval_obj = {}
        pd["fitScore"] = eval_obj.get("fitScore", 0)
        pd["fitBand"] = eval_obj.get("fitBand", "Not Evaluated")

        p_rounds = rounds_by_proc.get(int(pd["id"]), [])
        matched = [r for r in p_rounds if _round_matches(r)]
        if has_filters and not matched:
            continue
        pd["rounds"] = matched if has_filters else p_rounds
        pd["total_rounds"] = len(p_rounds)
        processes.append(pd)
        filtered_rounds.extend(matched if has_filters else p_rounds)

    return {
        "processes": processes,
        "rounds": filtered_rounds,
        "summary": summary,
        "filter_options": {
            "job_titles": distinct_jobs,
            "round_names": distinct_rounds,
            "statuses": list(INTERVIEW_ROUND_STATUSES),
        },
    }


def get_interview_assignment_options(job_master_id: Optional[int] = None) -> Dict[str, Any]:
    """
    Returns real persisted Job Masters, candidates associated with the selected job,
    saved workflows/rounds, authorized interviewers, and explicit missing-prerequisite
    reasons for the Interview Assignment creation flow. Never fabricates data.
    """
    jobs = list_job_masters(status="active", workspace_wide=True)
    selected_job = None
    if job_master_id is not None:
        selected_job = get_job_master_by_id(int(job_master_id), workspace_wide=True)

    conn = get_db_connection()
    iv_users = [
        {
            "app_user_id": u["id"],
            "user_id": u["supabase_user_id"],
            "full_name": u["full_name"] or u["email"],
            "email": u["email"],
            "role": u["role"],
        }
        for u in list_app_users(status="active")
        if u.get("supabase_user_id")
    ]

    candidates_for_job: List[Dict[str, Any]] = []
    workflows_for_job: List[Dict[str, Any]] = []
    missing_items: List[str] = []

    if selected_job is not None:
        jm_id = int(selected_job["id"])
        jt_lower = (selected_job.get("job_title") or "").strip().lower()
        cand_rows = conn.execute(
            """
            SELECT c.id, c.name, c.email, c.job_id, c.job_master_id,
                   COALESCE(c.job_title_snapshot, j.title, '') AS job_title,
                   c.evaluation_status,
                   sl.id AS shortlist_id, sl.status AS shortlist_status, sl.is_removed AS shortlist_removed,
                   cip.id AS process_id, cip.workflow_id AS process_workflow_id
              FROM candidates c
              LEFT JOIN jobs j ON j.id = c.job_id AND j.user_id IS NOT NULL
              LEFT JOIN shortlists sl ON sl.candidate_id = c.id AND sl.job_id = c.job_id AND sl.is_removed = 0
              LEFT JOIN candidate_interview_processes cip ON cip.candidate_id = c.id AND cip.job_id = c.job_id
             WHERE c.user_id IS NOT NULL
               AND (
                   c.job_master_id = ?
                   OR j.job_master_id = ?
                   OR (? != '' AND LOWER(TRIM(COALESCE(c.job_title_snapshot, j.title, ''))) = ?)
               )
             ORDER BY c.id DESC
            """,
            (jm_id, jm_id, jt_lower, jt_lower),
        ).fetchall()
        for cr in cand_rows:
            existing_rounds = []
            if cr["process_id"]:
                rd_rows = conn.execute(
                    """
                    SELECT id, sequence_order, round_name, interview_type, status
                      FROM candidate_interview_rounds
                     WHERE process_id = ?
                     ORDER BY sequence_order ASC, id ASC
                    """,
                    (cr["process_id"],),
                ).fetchall()
                existing_rounds = [dict(r) for r in rd_rows]
            candidates_for_job.append(
                {
                    "id": cr["id"],
                    "name": cr["name"],
                    "email": cr["email"] or "",
                    "job_id": cr["job_id"],
                    "job_title": cr["job_title"],
                    "shortlist_id": cr["shortlist_id"],
                    "shortlist_status": cr["shortlist_status"],
                    "process_id": cr["process_id"],
                    "process_workflow_id": cr["process_workflow_id"],
                    "existing_rounds": existing_rounds,
                }
            )

        wf_info = list_workflows_for_job(jm_id)
        for wf in wf_info.get("workflows", []):
            full_wf = get_interview_workflow_by_id(wf["id"])
            workflows_for_job.append(full_wf or wf)

        if not candidates_for_job:
            missing_items.append(
                f"No candidates are associated with '{selected_job['job_title']}' yet. Upload/evaluate candidates for this job in Resume Screening first."
            )
        if not any(w.get("status") == "active" for w in workflows_for_job):
            missing_items.append(
                f"No active saved interview workflow exists for '{selected_job['job_title']}'. Save and activate a workflow in Interview Workflow Builder first."
            )
        if not iv_users:
            missing_items.append(
                "No authorized active interviewers found in User Management."
            )
    conn.close()

    return {
        "jobs": jobs,
        "selected_job": selected_job,
        "candidates": candidates_for_job,
        "workflows": workflows_for_job,
        "interviewers": iv_users,
        "missing": missing_items,
    }


def create_and_schedule_interview_assignment(
    *,
    job_master_id: int,
    candidate_id: int,
    workflow_id: int,
    sequence_order: int,
    interviewer_user_ids: List[str],
    interview_date: str,
    start_time: str,
    interview_mode: str,
    meeting_location: str,
    duration_minutes: Optional[int] = None,
    timezone_name: str = "UTC",
    additional_instructions: str = "",
    notes: str = "",
    actor_user_id: str,
    actor_name: str,
) -> Dict[str, Any]:
    """
    Persists a real manual interview assignment end-to-end using existing tables:
    validates Job Master, Candidate-to-Job link, saved active Workflow/Round, and Interviewer,
    creates shortlist & interview process if not yet initialized, assigns interviewer(s),
    and schedules date/time/mode. Prevents duplicate assignments cleanly.
    """
    uid = _require_user_id(actor_user_id)
    jm = get_job_master_by_id(int(job_master_id), workspace_wide=True)
    if not jm:
        raise LookupError(f"Job Master ID {job_master_id} not found.")
    cand = get_candidate_by_id(int(candidate_id))
    if not cand:
        raise LookupError(f"Candidate ID {candidate_id} not found.")
    wf = get_interview_workflow_by_id(int(workflow_id))
    if not wf:
        raise LookupError(f"Interview workflow ID {workflow_id} not found.")
    if wf.get("status") != "active":
        raise ValueError(f"Workflow '{wf.get('name')}' is inactive. Activate it before assigning interviews.")
    if wf.get("job_master_id") and int(wf["job_master_id"]) != int(job_master_id):
        raise ValueError("Selected workflow does not belong to the chosen job.")

    cand_jm_id = cand.get("job_master_id")
    cand_title = (cand.get("job_title_snapshot") or cand.get("job_title") or "").strip().lower()
    jm_title = (jm.get("job_title") or "").strip().lower()
    if cand_jm_id and int(cand_jm_id) != int(job_master_id):
        raise ValueError("Selected candidate belongs to a different Job Master record.")
    if not cand_jm_id and jm_title and cand_title and cand_title != jm_title:
        raise ValueError("Selected candidate is not associated with the chosen job.")

    job_id = cand.get("job_id")
    if not job_id:
        raise ValueError("Candidate does not have an evaluated job upload record yet.")

    conn = get_db_connection()
    proc_row = conn.execute(
        "SELECT id FROM candidate_interview_processes WHERE candidate_id = ? AND job_id = ?",
        (int(candidate_id), int(job_id)),
    ).fetchone()
    sl_row = conn.execute(
        "SELECT id, status FROM shortlists WHERE candidate_id = ? AND job_id = ? AND is_removed = 0 LIMIT 1",
        (int(candidate_id), int(job_id)),
    ).fetchone()
    conn.close()

    sl_id = sl_row["id"] if sl_row else None
    if sl_row and sl_row["status"] == "Rejected":
        raise ValueError("Cannot assign interviews for a rejected candidate.")

    if not sl_row:
        created_sl = shortlist_candidate(
            candidate_id=int(candidate_id),
            job_id=int(job_id),
            job_master_id=int(job_master_id),
            status_value="Shortlisted",
            actor_user_id=uid,
            actor_name=actor_name,
            notes=notes or "Shortlisted via Interview Assignment",
        )
        sl_id = created_sl["id"]

    if not proc_row:
        proc_info = initiate_candidate_interview_process(
            candidate_id=int(candidate_id),
            shortlist_id=sl_id,
            workflow_id=int(workflow_id),
            notes=notes,
            actor_user_id=uid,
            actor_name=actor_name,
        )
        process_id = int(proc_info["id"])
    else:
        process_id = int(proc_row["id"])

    conn = get_db_connection()
    target_round = conn.execute(
        """
        SELECT id, status, round_name
          FROM candidate_interview_rounds
         WHERE process_id = ? AND sequence_order = ?
         LIMIT 1
        """,
        (process_id, int(sequence_order)),
    ).fetchone()
    conn.close()

    if not target_round:
        raise LookupError(f"Round #{sequence_order} was not found for candidate's interview process.")
    if target_round["status"] in ("Scheduled", "Rescheduled", "In Progress", "Completed"):
        raise FileExistsError(
            f"Round '{target_round['round_name']}' is already {target_round['status']}. Use Reschedule/Reassign on the existing row to avoid duplicate assignments."
        )

    round_instance_id = int(target_round["id"])
    assign_interviewers_to_round(
        round_instance_id,
        interviewer_user_ids=interviewer_user_ids,
        reason=notes or "Assigned from Interview Assignment screen",
        notes=notes,
        actor_user_id=uid,
        actor_name=actor_name,
    )
    scheduled_round = schedule_interview_round(
        round_instance_id,
        interview_date=interview_date,
        start_time=start_time,
        duration_minutes=duration_minutes,
        timezone_name=timezone_name,
        interview_mode=interview_mode,
        meeting_location=meeting_location,
        additional_instructions=additional_instructions,
        actor_user_id=uid,
        actor_name=actor_name,
    )
    return scheduled_round or {}


def assign_interviewers_to_round(
    round_instance_id: int,
    *,
    interviewer_user_ids: List[str],
    reason: str = "",
    notes: str = "",
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_ids: List[str] = []
    seen = set()
    for iv in interviewer_user_ids or []:
        s = str(iv or "").strip()
        if s and s not in seen:
            seen.add(s)
            cleaned_ids.append(s)

    if not cleaned_ids:
        raise ValueError("Select at least one active interviewer to assign.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        round_row = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name,
                   COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE cir.id = ? AND c.user_id IS NOT NULL
            """,
            (round_instance_id,),
        ).fetchone()
        if not round_row:
            conn.rollback()
            return None

        if round_row["status"] == "Completed":
            raise ValueError("Cannot modify interviewers for a completed interview round.")

        if not bool(round_row["allow_multiple_interviewers"]) and len(cleaned_ids) > 1:
            raise ValueError(
                f"Round '{round_row['round_name']}' is configured for a single interviewer only."
            )

        # Validate active interviewer accounts
        resolved_interviewers: List[Dict[str, Any]] = []
        for iv_uid in cleaned_ids:
            u_row = cur.execute(
                "SELECT * FROM app_users WHERE supabase_user_id = ? AND is_active = 1",
                (iv_uid,),
            ).fetchone()
            if not u_row:
                raise ValueError(f"Assigned user '{iv_uid}' is invalid or inactive.")
            resolved_interviewers.append(
                {
                    "user_id": iv_uid,
                    "full_name": u_row["full_name"] or u_row["email"],
                    "email": u_row["email"],
                }
            )

        prev_rows = cur.execute(
            "SELECT interviewer_user_id, interviewer_name, interviewer_email FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        prev_list = [dict(r) for r in prev_rows]
        prev_uid_set = {r["interviewer_user_id"] for r in prev_list}
        next_uid_set = {r["user_id"] for r in resolved_interviewers}

        is_reassignment = bool(prev_uid_set) and prev_uid_set != next_uid_set
        cleaned_reason = (reason or "").strip()
        if is_reassignment and not cleaned_reason:
            raise ValueError("A reason is required when changing or reassigning interviewers.")

        # If this round is already scheduled/rescheduled, ensure newly added interviewers have no overlapping conflict
        if round_row["status"] in _ACTIVE_OCCUPYING_STATUSES and round_row["start_utc"] and round_row["end_utc"]:
            conflicts = _find_schedule_conflicts_tx(
                cur,
                interview_round_id=round_instance_id,
                candidate_id=round_row["candidate_id"],
                interviewer_user_ids=cleaned_ids,
                start_utc=round_row["start_utc"],
                end_utc=round_row["end_utc"],
            )
            if conflicts["interviewer_conflicts"]:
                raise FileExistsError(" ".join(conflicts["messages"]))

        cur.execute(
            "DELETE FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        )
        for idx, iv in enumerate(resolved_interviewers):
            cur.execute(
                """
                INSERT INTO interview_round_interviewers (
                    interview_round_id, candidate_id, interviewer_user_id,
                    interviewer_name, interviewer_email, is_primary,
                    assignment_notes, assigned_by, assigned_by_name
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    round_instance_id,
                    round_row["candidate_id"],
                    iv["user_id"],
                    iv["full_name"],
                    iv["email"],
                    1 if idx == 0 else 0,
                    (notes or "").strip(),
                    uid,
                    actor_name or uid,
                ),
            )
            # Also ensure Part 1 legacy read table stays in sync for scoped Interviewer access
            cur.execute(
                """
                INSERT OR IGNORE INTO interview_assignments (candidate_id, interviewer_user_id, assigned_by, notes)
                VALUES (?, ?, ?, ?)
                """,
                (round_row["candidate_id"], iv["user_id"], uid, f"{round_row['round_name']}"),
            )

        prev_status = round_row["status"]
        next_status = "Assigned" if prev_status == "Not Assigned" else prev_status

        cur.execute(
            """
            UPDATE candidate_interview_rounds
               SET status = ?,
                   assigned_by = ?,
                   assigned_at = CURRENT_TIMESTAMP,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (next_status, uid, uid, round_instance_id),
        )

        new_hist_list = [
            {
                "interviewer_user_id": iv["user_id"],
                "interviewer_name": iv["full_name"],
                "interviewer_email": iv["email"],
            }
            for iv in resolved_interviewers
        ]
        action_name = "interviewer_changed" if is_reassignment else "assigned"
        names_joined = ", ".join(iv["full_name"] for iv in resolved_interviewers)
        _log_schedule_history_tx(
            cur,
            interview_round_id=round_instance_id,
            process_id=round_row["process_id"],
            candidate_id=round_row["candidate_id"],
            action=action_name,
            previous_status=prev_status,
            new_status=next_status,
            previous_interviewers=prev_list,
            new_interviewers=new_hist_list,
            reason=cleaned_reason,
            details=f"Assigned interviewer(s): {names_joined}",
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )

        # Notifications to previous (removed), new interviewers, and HR/Admin
        removed_uids = list(prev_uid_set - next_uid_set)
        event_type = "interviewer_changed" if is_reassignment else "new_assignment"
        notif_title = (
            f"Interviewer Changed: {round_row['candidate_name']}"
            if is_reassignment
            else f"New Interview Assignment: {round_row['candidate_name']}"
        )
        notif_msg = (
            f"{round_row['round_name']} ({round_row['job_title']}) assigned to {names_joined}."
            + (f" Reason: {cleaned_reason}" if cleaned_reason else "")
        )
        _create_notifications_tx(
            cur,
            event_type=event_type,
            title=notif_title,
            message=notif_msg,
            candidate_id=round_row["candidate_id"],
            interview_round_id=round_instance_id,
            interviewer_user_ids=cleaned_ids + removed_uids,
            actor_user_id=uid,
        )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_round_detail(round_instance_id, include_history=True)


def check_round_schedule_conflicts(
    round_instance_id: int,
    *,
    interview_date: str,
    start_time: str,
    end_time: Optional[str] = None,
    duration_minutes: Optional[int] = None,
    timezone_name: str = "UTC",
    interviewer_user_ids: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    row = conn.execute(
        "SELECT id, candidate_id, default_duration_minutes FROM candidate_interview_rounds WHERE id = ?",
        (round_instance_id,),
    ).fetchone()
    if not row:
        conn.close()
        return None

    eff_duration = duration_minutes if (duration_minutes is not None or (end_time and end_time.strip())) else row["default_duration_minutes"]
    window = parse_schedule_window_utc(
        interview_date=interview_date,
        start_time=start_time,
        end_time=end_time,
        duration_minutes=eff_duration,
        timezone_name=timezone_name,
    )

    if interviewer_user_ids is not None:
        check_uids = [str(u).strip() for u in interviewer_user_ids if str(u or "").strip()]
    else:
        iv_rows = conn.execute(
            "SELECT interviewer_user_id FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        check_uids = [r["interviewer_user_id"] for r in iv_rows]

    conflicts = _find_schedule_conflicts_tx(
        conn.cursor(),
        interview_round_id=round_instance_id,
        candidate_id=row["candidate_id"],
        interviewer_user_ids=check_uids,
        start_utc=window["start_utc"],
        end_utc=window["end_utc"],
    )
    conn.close()
    return {"window": window, **conflicts}


def schedule_interview_round(
    round_instance_id: int,
    *,
    interview_date: str,
    start_time: str,
    end_time: Optional[str] = None,
    duration_minutes: Optional[int] = None,
    timezone_name: str = "UTC",
    interview_mode: str,
    meeting_location: str = "",
    additional_instructions: str = "",
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_mode = normalize_interview_mode(interview_mode)
    cleaned_location = (meeting_location or "").strip()
    if not cleaned_location:
        if cleaned_mode == "Online":
            raise ValueError("Please enter the manual Meeting URL for an Online interview.")
        if cleaned_mode == "In-person":
            raise ValueError("Please enter the Office Location for an In-person interview.")
        raise ValueError("Please enter contact instructions for a Telephone interview.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        row = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name,
                   COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE cir.id = ? AND c.user_id IS NOT NULL
            """,
            (round_instance_id,),
        ).fetchone()
        if not row:
            conn.rollback()
            return None

        if row["status"] == "Not Assigned":
            raise ValueError("Cannot schedule an interview round before assigning at least one interviewer.")
        if row["status"] in ("Scheduled", "Rescheduled", "In Progress"):
            raise ValueError("This interview round is already scheduled. Use Reschedule to change the time.")
        if row["status"] == "Completed":
            raise ValueError("Cannot schedule a completed interview round.")

        iv_rows = cur.execute(
            "SELECT interviewer_user_id, interviewer_name, interviewer_email FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        iv_list = [dict(r) for r in iv_rows]
        if not iv_list:
            raise ValueError("Cannot schedule an interview round without an assigned interviewer.")

        eff_dur = duration_minutes if (duration_minutes is not None or (end_time and end_time.strip())) else row["default_duration_minutes"]
        window = parse_schedule_window_utc(
            interview_date=interview_date,
            start_time=start_time,
            end_time=end_time,
            duration_minutes=eff_dur,
            timezone_name=timezone_name,
        )

        conflicts = _find_schedule_conflicts_tx(
            cur,
            interview_round_id=round_instance_id,
            candidate_id=row["candidate_id"],
            interviewer_user_ids=[iv["interviewer_user_id"] for iv in iv_list],
            start_utc=window["start_utc"],
            end_utc=window["end_utc"],
        )
        if conflicts["has_conflicts"]:
            raise FileExistsError(" ".join(conflicts["messages"]))

        prev_status = row["status"]
        cur.execute(
            """
            UPDATE candidate_interview_rounds
               SET status = 'Scheduled',
                   interview_date = ?,
                   start_time = ?,
                   end_time = ?,
                   duration_minutes = ?,
                   timezone = ?,
                   start_utc = ?,
                   end_utc = ?,
                   interview_mode = ?,
                   meeting_location = ?,
                   additional_instructions = ?,
                   cancellation_reason = '',
                   scheduled_by = ?,
                   scheduled_at = CURRENT_TIMESTAMP,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                window["interview_date"],
                window["start_time"],
                window["end_time"],
                window["duration_minutes"],
                window["timezone"],
                window["start_utc"],
                window["end_utc"],
                cleaned_mode,
                cleaned_location,
                (additional_instructions or "").strip(),
                uid,
                uid,
                round_instance_id,
            ),
        )

        cur.execute(
            """
            UPDATE candidate_interview_processes
               SET status = CASE WHEN status = 'Initialized' THEN 'In Progress' ELSE status END,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (uid, row["process_id"]),
        )

        _log_schedule_history_tx(
            cur,
            interview_round_id=round_instance_id,
            process_id=row["process_id"],
            candidate_id=row["candidate_id"],
            action="scheduled",
            previous_status=prev_status,
            new_status="Scheduled",
            new_date=window["interview_date"],
            new_start_time=window["start_time"],
            new_end_time=window["end_time"],
            new_timezone=window["timezone"],
            new_interviewers=iv_list,
            new_mode=cleaned_mode,
            new_location=cleaned_location,
            details=f"Scheduled {row['round_name']} ({cleaned_mode}) on {window['interview_date']} {window['start_time']}–{window['end_time']} {window['timezone']}",
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )

        _create_notifications_tx(
            cur,
            event_type="interview_scheduled",
            title=f"Interview Scheduled: {row['candidate_name']}",
            message=f"{row['round_name']} ({row['job_title']}) scheduled for {window['interview_date']} {window['start_time']}–{window['end_time']} ({window['timezone']}, {cleaned_mode}).",
            candidate_id=row["candidate_id"],
            interview_round_id=round_instance_id,
            interviewer_user_ids=[iv["interviewer_user_id"] for iv in iv_list],
            actor_user_id=uid,
        )
        _sync_interview_round_reminders_tx(
            cur,
            round_instance_id=round_instance_id,
            candidate_id=row["candidate_id"],
            candidate_name=row["candidate_name"],
            round_name=row["round_name"],
            job_title=row["job_title"],
            start_utc_str=window["start_utc"],
            interviewer_user_ids=[iv["interviewer_user_id"] for iv in iv_list],
            clear_only=False,
        )
        _safe_trigger_workflow_email_tx(
            cur,
            event_key="interview_scheduled",
            candidate_id=row["candidate_id"],
            interview_round_id=round_instance_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            idempotency_key=f"email:sched:{round_instance_id}:{window['start_utc']}",
        )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_round_detail(round_instance_id, include_history=True)


def reschedule_interview_round(
    round_instance_id: int,
    *,
    interview_date: str,
    start_time: str,
    end_time: Optional[str] = None,
    duration_minutes: Optional[int] = None,
    timezone_name: str = "UTC",
    interview_mode: Optional[str] = None,
    meeting_location: Optional[str] = None,
    additional_instructions: Optional[str] = None,
    reason: str = "",
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_reason = (reason or "").strip()

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        row = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name,
                   COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE cir.id = ? AND c.user_id IS NOT NULL
            """,
            (round_instance_id,),
        ).fetchone()
        if not row:
            conn.rollback()
            return None

        if row["status"] in ("Not Assigned", "Assigned"):
            raise ValueError("Round has not been scheduled yet. Schedule it first.")
        if row["status"] == "Completed":
            raise ValueError("Cannot reschedule a completed interview round.")

        iv_rows = cur.execute(
            "SELECT interviewer_user_id, interviewer_name, interviewer_email FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        iv_list = [dict(r) for r in iv_rows]
        if not iv_list:
            raise ValueError("Cannot reschedule a round without an assigned interviewer.")

        next_mode = normalize_interview_mode(interview_mode) if interview_mode else (row["interview_mode"] or "Online")
        next_location = (meeting_location.strip() if meeting_location is not None else (row["meeting_location"] or "")).strip()
        if not next_location:
            raise ValueError("Meeting link, office location, or telephone instructions are required.")
        next_instructions = (
            additional_instructions.strip()
            if additional_instructions is not None
            else (row["additional_instructions"] or "")
        )

        eff_dur = (
            duration_minutes
            if (duration_minutes is not None or (end_time and end_time.strip()))
            else (row["duration_minutes"] or row["default_duration_minutes"])
        )
        window = parse_schedule_window_utc(
            interview_date=interview_date,
            start_time=start_time,
            end_time=end_time,
            duration_minutes=eff_dur,
            timezone_name=timezone_name,
        )

        conflicts = _find_schedule_conflicts_tx(
            cur,
            interview_round_id=round_instance_id,
            candidate_id=row["candidate_id"],
            interviewer_user_ids=[iv["interviewer_user_id"] for iv in iv_list],
            start_utc=window["start_utc"],
            end_utc=window["end_utc"],
        )
        if conflicts["has_conflicts"]:
            raise FileExistsError(" ".join(conflicts["messages"]))

        prev_status = row["status"]
        cur.execute(
            """
            UPDATE candidate_interview_rounds
               SET status = 'Rescheduled',
                   interview_date = ?,
                   start_time = ?,
                   end_time = ?,
                   duration_minutes = ?,
                   timezone = ?,
                   start_utc = ?,
                   end_utc = ?,
                   interview_mode = ?,
                   meeting_location = ?,
                   additional_instructions = ?,
                   cancellation_reason = '',
                   scheduled_by = ?,
                   scheduled_at = CURRENT_TIMESTAMP,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                window["interview_date"],
                window["start_time"],
                window["end_time"],
                window["duration_minutes"],
                window["timezone"],
                window["start_utc"],
                window["end_utc"],
                next_mode,
                next_location,
                next_instructions,
                uid,
                uid,
                round_instance_id,
            ),
        )

        _log_schedule_history_tx(
            cur,
            interview_round_id=round_instance_id,
            process_id=row["process_id"],
            candidate_id=row["candidate_id"],
            action="rescheduled",
            previous_status=prev_status,
            new_status="Rescheduled",
            previous_date=row["interview_date"],
            previous_start_time=row["start_time"],
            previous_end_time=row["end_time"],
            previous_timezone=row["timezone"],
            new_date=window["interview_date"],
            new_start_time=window["start_time"],
            new_end_time=window["end_time"],
            new_timezone=window["timezone"],
            previous_interviewers=iv_list,
            new_interviewers=iv_list,
            previous_mode=row["interview_mode"],
            new_mode=next_mode,
            previous_location=row["meeting_location"] or "",
            new_location=next_location,
            reason=cleaned_reason,
            details=(
                f"Rescheduled from {row['interview_date'] or 'unscheduled'} {row['start_time'] or ''} "
                f"to {window['interview_date']} {window['start_time']}–{window['end_time']} {window['timezone']}"
            ),
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )

        _create_notifications_tx(
            cur,
            event_type="interview_rescheduled",
            title=f"Interview Rescheduled: {row['candidate_name']}",
            message=f"{row['round_name']} ({row['job_title']}) moved to {window['interview_date']} {window['start_time']}–{window['end_time']} ({window['timezone']})."
            + (f" Reason: {cleaned_reason}" if cleaned_reason else ""),
            candidate_id=row["candidate_id"],
            interview_round_id=round_instance_id,
            interviewer_user_ids=[iv["interviewer_user_id"] for iv in iv_list],
            actor_user_id=uid,
        )
        _sync_interview_round_reminders_tx(
            cur,
            round_instance_id=round_instance_id,
            candidate_id=row["candidate_id"],
            candidate_name=row["candidate_name"],
            round_name=row["round_name"],
            job_title=row["job_title"],
            start_utc_str=window["start_utc"],
            interviewer_user_ids=[iv["interviewer_user_id"] for iv in iv_list],
            clear_only=False,
        )
        _safe_trigger_workflow_email_tx(
            cur,
            event_key="interview_rescheduled",
            candidate_id=row["candidate_id"],
            interview_round_id=round_instance_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            extra_vars={"notes": cleaned_reason},
        )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_round_detail(round_instance_id, include_history=True)


def cancel_interview_round(
    round_instance_id: int,
    *,
    reason: str,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_reason = (reason or "").strip()
    if not cleaned_reason:
        raise ValueError("A cancellation reason is required.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        row = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name,
                   COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE cir.id = ? AND c.user_id IS NOT NULL
            """,
            (round_instance_id,),
        ).fetchone()
        if not row:
            conn.rollback()
            return None

        if row["status"] == "Cancelled":
            raise ValueError("This interview round is already cancelled.")
        if row["status"] == "Completed":
            raise ValueError("Cannot cancel a completed interview round.")

        iv_rows = cur.execute(
            "SELECT interviewer_user_id, interviewer_name, interviewer_email FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        iv_list = [dict(r) for r in iv_rows]

        prev_status = row["status"]
        cur.execute(
            """
            UPDATE candidate_interview_rounds
               SET status = 'Cancelled',
                   cancellation_reason = ?,
                   cancelled_by = ?,
                   cancelled_at = CURRENT_TIMESTAMP,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (cleaned_reason, uid, uid, round_instance_id),
        )

        _log_schedule_history_tx(
            cur,
            interview_round_id=round_instance_id,
            process_id=row["process_id"],
            candidate_id=row["candidate_id"],
            action="cancelled",
            previous_status=prev_status,
            new_status="Cancelled",
            previous_date=row["interview_date"],
            previous_start_time=row["start_time"],
            previous_end_time=row["end_time"],
            previous_timezone=row["timezone"],
            previous_interviewers=iv_list,
            new_interviewers=iv_list,
            previous_mode=row["interview_mode"],
            previous_location=row["meeting_location"] or "",
            reason=cleaned_reason,
            details=f"Interview cancelled ({prev_status} -> Cancelled). Reason: {cleaned_reason}",
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )

        _create_notifications_tx(
            cur,
            event_type="interview_cancelled",
            title=f"Interview Cancelled: {row['candidate_name']}",
            message=f"{row['round_name']} ({row['job_title']}) was cancelled. Reason: {cleaned_reason}",
            candidate_id=row["candidate_id"],
            interview_round_id=round_instance_id,
            interviewer_user_ids=[iv["interviewer_user_id"] for iv in iv_list],
            actor_user_id=uid,
        )
        _sync_interview_round_reminders_tx(
            cur,
            round_instance_id=round_instance_id,
            candidate_id=row["candidate_id"],
            candidate_name=row["candidate_name"],
            round_name=row["round_name"],
            job_title=row["job_title"],
            start_utc_str=None,
            interviewer_user_ids=[],
            clear_only=True,
        )
        _safe_trigger_workflow_email_tx(
            cur,
            event_key="interview_cancelled",
            candidate_id=row["candidate_id"],
            interview_round_id=round_instance_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            extra_vars={"decision_reason": cleaned_reason},
        )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_round_detail(round_instance_id, include_history=True)


def list_my_interviews(
    interviewer_user_id: str,
    *,
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    round_name: Optional[str] = None,
    status: Optional[str] = None,
    quick_filter: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    viewer_timezone: str = "UTC",
) -> Dict[str, Any]:
    uid = _require_user_id(interviewer_user_id)
    try:
        viewer_tz = ZoneInfo((viewer_timezone or "UTC").strip() or "UTC")
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        viewer_tz = timezone.utc

    conn = get_db_connection()
    rows = conn.execute(
        f"""
        {_round_detail_select()}
          JOIN interview_round_interviewers my_iri
            ON my_iri.interview_round_id = cir.id AND my_iri.interviewer_user_id = ?
         WHERE c.user_id IS NOT NULL
         ORDER BY
           CASE WHEN cir.start_utc IS NULL THEN 1 ELSE 0 END ASC,
           cir.start_utc ASC,
           cir.id DESC
        """,
        (uid,),
    ).fetchall()
    round_ids = [int(r["id"]) for r in rows]
    inv_map = _fetch_round_interviewers_map(conn, round_ids)

    note_rows = conn.execute(
        "SELECT interview_round_id, notes, conduct_data_json, updated_at FROM interviewer_preparation_notes WHERE author_user_id = ?",
        (uid,),
    ).fetchall()
    my_notes_map = {int(nr["interview_round_id"]): nr for nr in note_rows}

    fb_rows = conn.execute(
        """
        SELECT id, interview_round_id, status, approval_status, decision, calculated_score,
               meets_passing_score, revision_reason, submitted_at, resubmitted_at
          FROM interview_feedback
         WHERE interviewer_user_id = ?
        """,
        (uid,),
    ).fetchall()
    my_fb_map = {int(fr["interview_round_id"]): dict(fr) for fr in fb_rows}

    prev_map: Dict[int, Optional[str]] = {}
    for r in rows:
        prev_row = conn.execute(
            """
            SELECT round_name, status
              FROM candidate_interview_rounds
             WHERE process_id = ? AND sequence_order < ?
             ORDER BY sequence_order DESC LIMIT 1
            """,
            (r["process_id"], r["sequence_order"]),
        ).fetchone()
        prev_map[int(r["id"])] = f"{prev_row['round_name']}: {prev_row['status']}" if prev_row else None
    conn.close()

    now_local = datetime.now(viewer_tz)
    today_str = now_local.strftime("%Y-%m-%d")
    tomorrow_str = (now_local + timedelta(days=1)).strftime("%Y-%m-%d")
    week_end_str = (now_local + timedelta(days=7)).strftime("%Y-%m-%d")

    items: List[Dict[str, Any]] = []
    for r in rows:
        item = _hydrate_round_instance_row(
            r,
            inv_map.get(int(r["id"]), []),
            previous_round_status=prev_map.get(int(r["id"])),
        )
        _enrich_round_eval_fields(item)
        # Convert start_utc/end_utc into viewer's local timezone for display without altering DB
        display_date = item.get("interview_date")
        display_start = item.get("start_time")
        display_end = item.get("end_time")
        if item.get("start_utc") and item.get("end_utc"):
            try:
                s_utc = datetime.strptime(item["start_utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
                e_utc = datetime.strptime(item["end_utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
                s_loc = s_utc.astimezone(viewer_tz)
                e_loc = e_utc.astimezone(viewer_tz)
                display_date = s_loc.strftime("%Y-%m-%d")
                display_start = s_loc.strftime("%H:%M")
                display_end = e_loc.strftime("%H:%M")
            except ValueError:
                pass
        item["viewer_date"] = display_date
        item["viewer_start_time"] = display_start
        item["viewer_end_time"] = display_end
        item["viewer_timezone"] = str(viewer_tz)

        note_entry = my_notes_map.get(int(item["id"]))
        note_cd = normalize_conduct_data(_safe_json_loads(note_entry["conduct_data_json"], {})) if note_entry else {}
        item["has_preparation_notes"] = bool(
            note_entry
            and (
                (note_entry["notes"] or "").strip()
                or bool(note_cd.get("questions"))
                or any(str(v or "").strip() for v in (note_cd.get("conduct_notes") or {}).values())
            )
        )
        item["my_preparation_notes_updated_at"] = note_entry["updated_at"] if note_entry else None
        fb_entry = my_fb_map.get(int(item["id"]))
        item["my_feedback_id"] = fb_entry["id"] if fb_entry else None
        item["my_feedback_status"] = fb_entry["status"] if fb_entry else "Pending"
        item["my_feedback_approval_status"] = fb_entry["approval_status"] if fb_entry else ""
        item["my_feedback_decision"] = fb_entry["decision"] if fb_entry else ""
        item["my_feedback_calculated_score"] = fb_entry["calculated_score"] if fb_entry else None
        item["my_feedback_revision_reason"] = fb_entry["revision_reason"] if fb_entry else ""
        items.append(item)

    # Dashboard metrics computed strictly over caller's assigned interviews
    summary = {
        "total_assigned": len(items),
        "today": sum(
            1
            for it in items
            if (it.get("viewer_date") or it.get("interview_date")) == today_str
            and it.get("status") != "Cancelled"
        ),
        "upcoming": sum(
            1
            for it in items
            if it.get("status") in ("Scheduled", "Rescheduled", "In Progress")
            and (it.get("viewer_date") or it.get("interview_date") or "") >= today_str
        ),
        "completed": sum(1 for it in items if it.get("status") == "Completed"),
        "cancelled_or_rescheduled": sum(
            1 for it in items if it.get("status") in ("Cancelled", "Rescheduled")
        ),
    }

    # Interviewer availability & daily workload summary
    active_sched = [
        it
        for it in items
        if it.get("status") in ("Scheduled", "Rescheduled", "In Progress")
        and it.get("start_utc")
        and it.get("end_utc")
    ]
    personal_conflicts: List[Dict[str, Any]] = []
    for i in range(len(active_sched)):
        for j in range(i + 1, len(active_sched)):
            a, b = active_sched[i], active_sched[j]
            if a["start_utc"] < b["end_utc"] and a["end_utc"] > b["start_utc"]:
                personal_conflicts.append(
                    {
                        "round_a_id": a["id"],
                        "round_a_label": f"{a['candidate_name']} — {a['round_name']}",
                        "round_b_id": b["id"],
                        "round_b_label": f"{b['candidate_name']} — {b['round_name']}",
                        "date": a.get("viewer_date") or a.get("interview_date"),
                        "time": f"{a.get('viewer_start_time') or a.get('start_time')} vs {b.get('viewer_start_time') or b.get('start_time')}",
                    }
                )

    workload_map: Dict[str, Dict[str, Any]] = {}
    for it in active_sched:
        dk = it.get("viewer_date") or it.get("interview_date") or ""
        if not dk:
            continue
        if dk not in workload_map:
            workload_map[dk] = {"date": dk, "count": 0, "total_minutes": 0}
        workload_map[dk]["count"] += 1
        workload_map[dk]["total_minutes"] += int(it.get("duration_minutes") or it.get("default_duration_minutes") or 45)

    upcoming_preview = [
        {
            "id": it["id"],
            "candidate_name": it["candidate_name"],
            "job_title": it["job_title"],
            "round_name": it["round_name"],
            "status": it["status"],
            "date": it.get("viewer_date") or it.get("interview_date"),
            "start_time": it.get("viewer_start_time") or it.get("start_time"),
            "end_time": it.get("viewer_end_time") or it.get("end_time"),
            "interview_mode": it.get("interview_mode"),
        }
        for it in active_sched
        if (it.get("viewer_date") or it.get("interview_date") or "") >= today_str
    ][:5]

    distinct_jobs = sorted({(i.get("job_title") or "").strip() for i in items if (i.get("job_title") or "").strip()})
    distinct_rounds = sorted({(i.get("round_name") or "").strip() for i in items if (i.get("round_name") or "").strip()})

    qf = (quick_filter or "all").strip().lower()
    filtered: List[Dict[str, Any]] = []
    for it in items:
        it_date = it.get("viewer_date") or it.get("interview_date") or ""
        if qf == "today":
            if it_date != today_str or it.get("status") == "Cancelled":
                continue
        elif qf == "tomorrow":
            if it_date != tomorrow_str or it.get("status") == "Cancelled":
                continue
        elif qf == "this_week":
            if not (today_str <= it_date <= week_end_str) or it.get("status") == "Cancelled":
                continue
        elif qf == "upcoming":
            if it.get("status") not in ("Scheduled", "Rescheduled", "In Progress") or it_date < today_str:
                continue
        elif qf == "completed":
            if it.get("status") != "Completed":
                continue

        if q and q.strip():
            needle = q.strip().lower()
            if not (
                needle in (it.get("candidate_name") or "").lower()
                or needle in (it.get("job_title") or "").lower()
                or needle in (it.get("round_name") or "").lower()
            ):
                continue
        if job_title and job_title.strip() and job_title.strip().lower() != "all":
            if (it.get("job_title") or "").strip().lower() != job_title.strip().lower():
                continue
        if round_name and round_name.strip() and round_name.strip().lower() != "all":
            if (it.get("round_name") or "").strip().lower() != round_name.strip().lower():
                continue
        if status and status.strip() and status.strip().lower() != "all":
            if (it.get("status") or "").lower() != status.strip().lower():
                continue
        if start_date and start_date.strip():
            if not it_date or it_date < start_date.strip():
                continue
        if end_date and end_date.strip():
            if not it_date or it_date > end_date.strip():
                continue
        filtered.append(it)

    return {
        "interviews": filtered,
        "count": len(filtered),
        "total_assigned": len(items),
        "summary": summary,
        "availability": {
            "upcoming_interviews": upcoming_preview,
            "conflicts": personal_conflicts,
            "daily_workload": [workload_map[k] for k in sorted(workload_map.keys())],
        },
        "job_titles": distinct_jobs,
        "round_names": distinct_rounds,
    }


def _ensure_starting_soon_notifications_tx(conn: sqlite3.Connection, user_id: str) -> None:
    """Create at most one 'interview_starting_soon' reminder per upcoming round within 60 minutes."""
    now_utc = datetime.now(timezone.utc)
    window_start = (now_utc - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
    window_end = (now_utc + timedelta(minutes=60)).strftime("%Y-%m-%dT%H:%M:%SZ")
    upcoming_rows = conn.execute(
        """
        SELECT cir.id, cir.candidate_id, cir.round_name, cir.interview_date,
               cir.start_time, cir.timezone, c.name AS candidate_name,
               COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
          FROM candidate_interview_rounds cir
          JOIN interview_round_interviewers iri
            ON iri.interview_round_id = cir.id AND iri.interviewer_user_id = ?
          JOIN candidates c ON c.id = cir.candidate_id
          LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
          LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
         WHERE cir.status IN ('Scheduled', 'Rescheduled')
           AND cir.start_utc IS NOT NULL
           AND cir.start_utc >= ?
           AND cir.start_utc <= ?
        """,
        (user_id, window_start, window_end),
    ).fetchall()
    if not upcoming_rows:
        return
    cur = conn.cursor()
    changed = False
    for ur in upcoming_rows:
        exists = cur.execute(
            """
            SELECT 1 FROM notifications
             WHERE user_id = ? AND interview_round_id = ? AND event_type = 'interview_starting_soon'
             LIMIT 1
            """,
            (user_id, ur["id"]),
        ).fetchone()
        if not exists:
            cur.execute(
                """
                INSERT INTO notifications (
                    user_id, event_type, title, message, candidate_id, interview_round_id, is_read, created_by
                ) VALUES (?, 'interview_starting_soon', ?, ?, ?, ?, 0, 'system')
                """,
                (
                    user_id,
                    f"Interview Starting Soon: {ur['candidate_name']}",
                    f"{ur['round_name']} ({ur['job_title']}) starts at {ur['start_time']} ({ur['timezone']}).",
                    ur["candidate_id"],
                    ur["id"],
                ),
            )
            changed = True
    if changed:
        conn.commit()


def list_user_notifications(
    user_id: str,
    *,
    unread_only: bool = False,
    limit: int = 50,
    category: Optional[str] = None,
    priority: Optional[str] = None,
    q: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    view_filter: Optional[str] = None,
) -> Dict[str, Any]:
    uid = _require_user_id(user_id)
    conn = get_db_connection()
    _ensure_starting_soon_notifications_tx(conn, uid)
    prefs = _get_user_prefs_tx(conn.cursor(), uid)
    tz_name = prefs.get("timezone") or "UTC"

    clauses = ["user_id = ?"]
    params: List[Any] = [uid]

    vf = (view_filter or "").strip().lower()
    if vf == "archived":
        clauses.append("COALESCE(is_archived, 0) = 1")
    else:
        clauses.append("COALESCE(is_archived, 0) = 0")
        if unread_only or vf == "unread":
            clauses.append("is_read = 0")
        elif vf == "read":
            clauses.append("is_read = 1")
        elif vf == "reminders":
            clauses.append("COALESCE(is_reminder, 0) = 1")
        elif vf == "action_required":
            clauses.append("COALESCE(action_required, 0) = 1")

    if category and category.strip() and category.strip().lower() != "all":
        clauses.append("COALESCE(category, 'Recruitment') = ?")
        params.append(category.strip())
    if priority and priority.strip() and priority.strip().lower() != "all":
        clauses.append("COALESCE(priority, 'Medium') = ?")
        params.append(priority.strip())
    if q and q.strip():
        needle = f"%{q.strip().lower()}%"
        clauses.append("(LOWER(title) LIKE ? OR LOWER(message) LIKE ? OR LOWER(event_type) LIKE ?)")
        params.extend([needle, needle, needle])
    if start_date and start_date.strip():
        clauses.append("DATE(created_at) >= ?")
        params.append(start_date.strip()[:10])
    if end_date and end_date.strip():
        clauses.append("DATE(created_at) <= ?")
        params.append(end_date.strip()[:10])

    where_sql = " AND ".join(clauses)
    rows = conn.execute(
        f"SELECT * FROM notifications WHERE {where_sql} ORDER BY id DESC LIMIT ?",
        tuple(params + [max(1, min(int(limit), 200))]),
    ).fetchall()

    counts_row = conn.execute(
        """
        SELECT
            SUM(CASE WHEN COALESCE(is_archived, 0) = 0 THEN 1 ELSE 0 END) AS all_cnt,
            SUM(CASE WHEN COALESCE(is_archived, 0) = 0 AND is_read = 0 THEN 1 ELSE 0 END) AS unread_cnt,
            SUM(CASE WHEN COALESCE(is_archived, 0) = 0 AND is_read = 1 THEN 1 ELSE 0 END) AS read_cnt,
            SUM(CASE WHEN COALESCE(is_archived, 0) = 0 AND COALESCE(is_reminder, 0) = 1 THEN 1 ELSE 0 END) AS rem_cnt,
            SUM(CASE WHEN COALESCE(is_archived, 0) = 0 AND COALESCE(action_required, 0) = 1 THEN 1 ELSE 0 END) AS act_cnt,
            SUM(CASE WHEN COALESCE(is_archived, 0) = 1 THEN 1 ELSE 0 END) AS arch_cnt
          FROM notifications
         WHERE user_id = ?
        """,
        (uid,),
    ).fetchone()
    conn.close()

    unread_count = int((counts_row["unread_cnt"] if counts_row else 0) or 0)
    counts = {
        "all": int((counts_row["all_cnt"] if counts_row else 0) or 0),
        "unread": unread_count,
        "read": int((counts_row["read_cnt"] if counts_row else 0) or 0),
        "reminders": int((counts_row["rem_cnt"] if counts_row else 0) or 0),
        "action_required": int((counts_row["act_cnt"] if counts_row else 0) or 0),
        "archived": int((counts_row["arch_cnt"] if counts_row else 0) or 0),
    }

    items = []
    for r in rows:
        d = dict(r)
        d["is_read"] = bool(d.get("is_read", 0))
        d["is_reminder"] = bool(d.get("is_reminder", 0))
        d["action_required"] = bool(d.get("action_required", 0))
        d["is_archived"] = bool(d.get("is_archived", 0))
        d["display_created_at"] = _format_in_user_tz(d.get("created_at"), tz_name)
        items.append(d)
    return {"notifications": items, "unread_count": unread_count, "counts": counts}


def mark_notification_read(
    user_id: str,
    *,
    notification_id: Optional[int] = None,
) -> Dict[str, Any]:
    uid = _require_user_id(user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    if notification_id is not None:
        cur.execute(
            "UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, CURRENT_TIMESTAMP) WHERE id = ? AND user_id = ?",
            (notification_id, uid),
        )
    else:
        cur.execute(
            "UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, CURRENT_TIMESTAMP) WHERE user_id = ? AND is_read = 0",
            (uid,),
        )
    updated = cur.rowcount
    conn.commit()
    unread_count = conn.execute(
        "SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0 AND COALESCE(is_archived, 0) = 0",
        (uid,),
    ).fetchone()[0]
    conn.close()
    return {"updated_count": int(updated or 0), "unread_count": int(unread_count or 0)}


def archive_user_notification(
    user_id: str,
    notification_id: int,
    *,
    archived: bool = True,
) -> bool:
    uid = _require_user_id(user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    if archived:
        cur.execute(
            "UPDATE notifications SET is_archived = 1, archived_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?",
            (notification_id, uid),
        )
    else:
        cur.execute(
            "UPDATE notifications SET is_archived = 0, archived_at = NULL WHERE id = ? AND user_id = ?",
            (notification_id, uid),
        )
    changed = cur.rowcount > 0
    conn.commit()
    conn.close()
    return changed


# ----------------------------------------------------------------------------
# Interviewer Preparation Notes & Lifecycle Transitions (Part 5)
# ----------------------------------------------------------------------------


def normalize_conduct_data(raw: Any) -> Dict[str, Any]:
    obj = raw if isinstance(raw, dict) else {}
    raw_qs = obj.get("questions") if isinstance(obj.get("questions"), list) else []
    questions: List[Dict[str, Any]] = []
    for idx, q in enumerate(raw_qs[:50]):
        if isinstance(q, str):
            q_txt = q.strip()
            if not q_txt:
                continue
            questions.append({
                "id": f"q-{idx + 1}",
                "question": q_txt[:1000],
                "category": "Role Competency",
                "source": "assistant",
                "asked": False,
                "note": "",
                "candidate_answer": "",
                "strong_answer_guide": "",
            })
        elif isinstance(q, dict):
            q_txt = str(q.get("question") or q.get("text") or "").strip()
            if not q_txt:
                continue
            questions.append({
                "id": str(q.get("id") or f"q-{idx + 1}")[:64],
                "question": q_txt[:1000],
                "category": str(q.get("category") or "Role Competency").strip()[:80],
                "source": str(q.get("source") or "assistant").strip()[:40],
                "asked": bool(q.get("asked", False)),
                "note": str(q.get("note") or "")[:2000],
                "candidate_answer": str(q.get("candidate_answer") or "")[:4000],
                "strong_answer_guide": str(q.get("strong_answer_guide") or "")[:2000],
            })

    cn_raw = obj.get("conduct_notes") if isinstance(obj.get("conduct_notes"), dict) else {}
    conduct_notes = {
        "candidate_answers": str(cn_raw.get("candidate_answers") or "")[:6000],
        "observations": str(cn_raw.get("observations") or "")[:4000],
        "strengths": str(cn_raw.get("strengths") or "")[:4000],
        "weaknesses": str(cn_raw.get("weaknesses") or "")[:4000],
        "concerns": str(cn_raw.get("concerns") or "")[:4000],
        "follow_up_notes": str(cn_raw.get("follow_up_notes") or "")[:4000],
    }
    return {
        "questions": questions,
        "conduct_notes": conduct_notes,
    }


def _split_question_lines(raw_text: str) -> List[str]:
    out: List[str] = []
    for line in (raw_text or "").splitlines():
        cleaned = re.sub(r"^(?:\d+[.)]\s*|[-*•]\s*)", "", line).strip()
        if cleaned and len(cleaned) >= 6:
            out.append(cleaned)
    return out


def _fetch_prior_round_context_for_round(
    conn: sqlite3.Connection,
    process_id: int,
    sequence_order: int,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    prev_rounds = conn.execute(
        """
        SELECT id, round_name, sequence_order, interview_type, status
          FROM candidate_interview_rounds
         WHERE process_id = ? AND sequence_order < ?
         ORDER BY sequence_order ASC, id ASC
        """,
        (process_id, sequence_order),
    ).fetchall()
    if not prev_rounds:
        return [], []

    round_ids = [int(r["id"]) for r in prev_rounds]
    round_meta = {int(r["id"]): dict(r) for r in prev_rounds}
    ph = ",".join("?" for _ in round_ids)

    fb_rows = conn.execute(
        f"""
        SELECT interview_round_id, interviewer_name, status, decision, overall_rating,
               technical_rating, communication_rating, key_strengths, areas_of_improvement,
               technical_observations, concerns_risks, questions_asked, candidate_responses,
               recommended_next_steps, submitted_at, resubmitted_at
          FROM interview_feedback
         WHERE interview_round_id IN ({ph})
           AND status IN ('Submitted', 'Resubmitted')
         ORDER BY interview_round_id ASC, id ASC
        """,
        round_ids,
    ).fetchall()

    prev_feedbacks: List[Dict[str, Any]] = []
    seen_q_low: set = set()
    prev_questions: List[str] = []

    def _add_prev_q(q_txt: str):
        clean = str(q_txt or "").strip()
        if not clean or len(clean) < 6:
            return
        k = re.sub(r"[^a-z0-9]+", " ", clean.lower()).strip()
        if k and k not in seen_q_low:
            seen_q_low.add(k)
            prev_questions.append(clean)

    for fr in fb_rows:
        meta = round_meta.get(int(fr["interview_round_id"]), {})
        prev_feedbacks.append({
            "interview_round_id": int(fr["interview_round_id"]),
            "round_name": meta.get("round_name") or "Previous Round",
            "sequence_order": meta.get("sequence_order"),
            "interview_type": meta.get("interview_type") or "",
            "interviewer_name": fr["interviewer_name"] or "",
            "status": fr["status"],
            "decision": fr["decision"] or "",
            "overall_rating": fr["overall_rating"],
            "technical_rating": fr["technical_rating"],
            "communication_rating": fr["communication_rating"],
            "key_strengths": fr["key_strengths"] or "",
            "areas_of_improvement": fr["areas_of_improvement"] or "",
            "technical_observations": fr["technical_observations"] or "",
            "concerns_risks": fr["concerns_risks"] or "",
            "questions_asked": fr["questions_asked"] or "",
            "candidate_responses": fr["candidate_responses"] or "",
            "recommended_next_steps": fr["recommended_next_steps"] or "",
            "submitted_at": fr["resubmitted_at"] or fr["submitted_at"],
        })
        for ql in _split_question_lines(fr["questions_asked"] or ""):
            _add_prev_q(ql)

    note_rows = conn.execute(
        f"""
        SELECT interview_round_id, conduct_data_json
          FROM interviewer_preparation_notes
         WHERE interview_round_id IN ({ph})
        """,
        round_ids,
    ).fetchall()
    for nr in note_rows:
        cd = normalize_conduct_data(_safe_json_loads(nr["conduct_data_json"], {}))
        for q_item in cd.get("questions") or []:
            if q_item.get("asked") or q_item.get("candidate_answer"):
                _add_prev_q(q_item.get("question") or "")

    return prev_feedbacks, prev_questions


def get_interviewer_preparation_note(
    round_instance_id: int,
    *,
    author_user_id: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(author_user_id)
    conn = get_db_connection()
    round_exists = conn.execute(
        "SELECT id, candidate_id FROM candidate_interview_rounds WHERE id = ?",
        (round_instance_id,),
    ).fetchone()
    if not round_exists:
        conn.close()
        return None
    row = conn.execute(
        """
        SELECT * FROM interviewer_preparation_notes
         WHERE interview_round_id = ? AND author_user_id = ?
        """,
        (round_instance_id, uid),
    ).fetchone()
    conn.close()
    if row:
        d = dict(row)
        d["conduct_data"] = normalize_conduct_data(_safe_json_loads(d.pop("conduct_data_json", None), {}))
        return d
    return {
        "interview_round_id": round_instance_id,
        "candidate_id": round_exists["candidate_id"],
        "author_user_id": uid,
        "notes": "",
        "conduct_data": normalize_conduct_data({}),
        "updated_at": None,
    }


def upsert_interviewer_preparation_note(
    round_instance_id: int,
    *,
    author_user_id: str,
    author_name: str,
    notes: str,
    conduct_data: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(author_user_id)
    cleaned_notes = str(notes or "")
    conn = get_db_connection()
    cur = conn.cursor()
    round_row = cur.execute(
        "SELECT id, candidate_id FROM candidate_interview_rounds WHERE id = ?",
        (round_instance_id,),
    ).fetchone()
    if not round_row:
        conn.close()
        return None

    existing = cur.execute(
        "SELECT conduct_data_json FROM interviewer_preparation_notes WHERE interview_round_id = ? AND author_user_id = ?",
        (round_instance_id, uid),
    ).fetchone()
    if conduct_data is not None:
        normalized_cd = normalize_conduct_data(conduct_data)
        cd_json = json.dumps(normalized_cd)
    elif existing and existing["conduct_data_json"]:
        cd_json = existing["conduct_data_json"]
    else:
        cd_json = "{}"

    cur.execute(
        """
        INSERT INTO interviewer_preparation_notes (
            interview_round_id, candidate_id, author_user_id, author_name, notes, conduct_data_json
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(interview_round_id, author_user_id) DO UPDATE SET
            author_name = excluded.author_name,
            notes = excluded.notes,
            conduct_data_json = excluded.conduct_data_json,
            updated_at = CURRENT_TIMESTAMP
        """,
        (round_instance_id, round_row["candidate_id"], uid, author_name or uid, cleaned_notes, cd_json),
    )
    conn.commit()
    row = cur.execute(
        "SELECT * FROM interviewer_preparation_notes WHERE interview_round_id = ? AND author_user_id = ?",
        (round_instance_id, uid),
    ).fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    d["conduct_data"] = normalize_conduct_data(_safe_json_loads(d.pop("conduct_data_json", None), {}))
    return d


def transition_interview_round_lifecycle(
    round_instance_id: int,
    *,
    target_status: str,
    reason: str = "",
    actor_user_id: str,
    actor_name: str,
    can_manage_interviews: bool = False,
) -> Optional[Dict[str, Any]]:
    """
    Validate and perform interviewer lifecycle transitions ('In Progress', 'Completed').
    Enforces ownership, schedule eligibility, conflict-free concurrent multi-interviewer updates,
    and full audit history without triggering Pass/Fail decisions or Part 6 feedback.
    """
    uid = _require_user_id(actor_user_id)
    desired = (target_status or "").strip()
    if desired not in ("In Progress", "Completed"):
        raise ValueError("Lifecycle updates can only transition a round to 'In Progress' or 'Completed'.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        row = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
             WHERE cir.id = ? AND c.user_id IS NOT NULL
            """,
            (round_instance_id,),
        ).fetchone()
        if not row:
            conn.rollback()
            return None

        is_assigned = (
            cur.execute(
                "SELECT 1 FROM interview_round_interviewers WHERE interview_round_id = ? AND interviewer_user_id = ?",
                (round_instance_id, uid),
            ).fetchone()
            is not None
        )
        if not can_manage_interviews and not is_assigned:
            raise PermissionError("Access denied: you are not assigned to this interview round.")

        iv_rows = cur.execute(
            "SELECT interviewer_user_id, interviewer_name, interviewer_email FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        iv_list = [dict(r) for r in iv_rows]
        current_status = row["status"]

        if current_status == "Cancelled":
            raise ValueError("Cancelled interviews cannot be started or updated.")
        if current_status == "Completed":
            raise ValueError("Completed interviews cannot be started or transitioned again.")

        if desired == "In Progress":
            if current_status == "In Progress":
                raise FileExistsError("This interview is already marked In Progress.")
            if current_status not in ("Scheduled", "Rescheduled"):
                raise ValueError("An interview must be Scheduled (or Rescheduled) with an interviewer before starting.")
            if not row["interview_date"] or not row["start_time"]:
                raise ValueError("Interview schedule details are incomplete; cannot start.")

            cur.execute(
                """
                UPDATE candidate_interview_rounds
                   SET status = 'In Progress',
                       started_at = CURRENT_TIMESTAMP,
                       started_by = ?,
                       updated_by = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (uid, uid, round_instance_id),
            )
            action_name = "interview_started"
            details = f"Interview started by {actor_name or uid}."
        else:
            # desired == "Completed"
            if current_status not in ("In Progress", "Scheduled", "Rescheduled"):
                raise ValueError("Only Scheduled, Rescheduled, or In Progress interviews can be marked Completed.")
            if not row["interview_date"] or not row["start_time"]:
                raise ValueError("Unscheduled interviews cannot be marked Completed.")

            cur.execute(
                """
                UPDATE candidate_interview_rounds
                   SET status = 'Completed',
                       started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
                       started_by = COALESCE(started_by, ?),
                       completed_at = CURRENT_TIMESTAMP,
                       completed_by = ?,
                       updated_by = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (uid, uid, uid, round_instance_id),
            )
            action_name = "interview_completed"
            details = f"Interview marked Completed by {actor_name or uid}."
            _maybe_notify_ready_for_final_review_tx(
                cur,
                candidate_id=int(row["candidate_id"]),
                job_id=row["job_id"],
                process_id=int(row["process_id"]),
                round_instance_id=round_instance_id,
                actor_user_id=uid,
            )

        _log_schedule_history_tx(
            cur,
            interview_round_id=round_instance_id,
            process_id=row["process_id"],
            candidate_id=row["candidate_id"],
            action=action_name,
            previous_status=current_status,
            new_status=desired,
            previous_date=row["interview_date"],
            previous_start_time=row["start_time"],
            previous_end_time=row["end_time"],
            previous_timezone=row["timezone"],
            new_date=row["interview_date"],
            new_start_time=row["start_time"],
            new_end_time=row["end_time"],
            new_timezone=row["timezone"],
            previous_interviewers=iv_list,
            new_interviewers=iv_list,
            previous_mode=row["interview_mode"],
            new_mode=row["interview_mode"],
            reason=(reason or "").strip(),
            details=details,
            changed_by=uid,
            changed_by_name=actor_name or uid,
        )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_interview_round_detail(round_instance_id, include_history=True, viewer_user_id=uid)


# ----------------------------------------------------------------------------
# Part 6 – Interview Feedback, Dynamic Criteria & Evaluation Review
# ----------------------------------------------------------------------------

FEEDBACK_STATUSES = (
    "Draft",
    "Submitted",
    "Revision Requested",
    "Resubmitted",
)

RECOMMENDED_NEXT_STEPS_OPTIONS = (
    "Proceed to Next Round",
    "Do Not Proceed",
    "Keep on Hold",
    "Additional Evaluation Required",
)

RATING_SCALE_LABELS = {
    1: "Poor",
    2: "Below Expectations",
    3: "Meets Expectations",
    4: "Good",
    5: "Excellent",
}

DECISION_DESCRIPTIONS = {
    "Pass": "Candidate meets the requirements of this interview round and can proceed.",
    "Fail": "Candidate does not meet the required criteria for this round.",
    "Hold": "Decision is temporarily pending additional information or internal discussion.",
    "Needs Further Review": "Additional evaluation or clarification is required before making a decision.",
}

DEFAULT_EVALUATION_CATEGORIES = (
    {
        "category_key": "technical_rating",
        "label": "Technical / Role-Specific",
        "description": "Depth and accuracy in core role competencies and technical execution.",
        "evaluation_mode": "numeric_rating",
        "weight": 25.0,
        "is_required": True,
        "is_builtin": True,
    },
    {
        "category_key": "problem_solving_rating",
        "label": "Problem-Solving",
        "description": "Analytical reasoning, trade-off analysis, and debugging approach.",
        "evaluation_mode": "numeric_rating",
        "weight": 20.0,
        "is_required": True,
        "is_builtin": True,
    },
    {
        "category_key": "experience_rating",
        "label": "Relevant Experience",
        "description": "Practical applicability of prior experience to the role scope.",
        "evaluation_mode": "numeric_rating",
        "weight": 20.0,
        "is_required": True,
        "is_builtin": True,
    },
    {
        "category_key": "communication_rating",
        "label": "Communication",
        "description": "Clarity, structured articulation, and active collaboration.",
        "evaluation_mode": "numeric_rating",
        "weight": 20.0,
        "is_required": True,
        "is_builtin": True,
    },
    {
        "category_key": "professionalism_rating",
        "label": "Professionalism",
        "description": "Ownership mindset, poise, preparedness, and team fit.",
        "evaluation_mode": "numeric_rating",
        "weight": 15.0,
        "is_required": True,
        "is_builtin": True,
    },
)

BUILTIN_CATEGORY_KEYS = {c["category_key"] for c in DEFAULT_EVALUATION_CATEGORIES}


def _safe_json_loads(raw: Any, fallback: Any) -> Any:
    if isinstance(raw, (list, dict)):
        return raw
    if not raw:
        return fallback
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, type(fallback)) else fallback
    except (TypeError, ValueError):
        return fallback


def _hydrate_feedback_row(row: sqlite3.Row, revisions: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    d = dict(row)
    raw_mode = str(d.get("feedback_mode") or "detailed").strip().lower()
    d["feedback_mode"] = raw_mode if raw_mode in ("short", "detailed") else "detailed"
    d["supporting_evidence"] = d.get("supporting_evidence") or ""
    d["custom_category_ratings"] = _safe_json_loads(d.pop("custom_category_ratings_json", "[]"), [])
    d["skill_evaluations"] = _safe_json_loads(d.pop("skill_evaluations_json", "[]"), [])
    if d.get("meets_passing_score") is None:
        d["meets_passing_score"] = None
    else:
        d["meets_passing_score"] = bool(d["meets_passing_score"])
    if revisions is not None:
        d["revisions"] = revisions
    return d


def _hydrate_revision_row(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    d["previous_snapshot"] = _safe_json_loads(d.pop("previous_snapshot_json", ""), {})
    d["new_snapshot"] = _safe_json_loads(d.pop("new_snapshot_json", ""), {})
    return d


def _fetch_applicable_criteria(
    conn: sqlite3.Connection,
    *,
    job_master_id: Optional[int],
    workflow_round_id: Optional[int],
) -> List[Dict[str, Any]]:
    """Return active HR-configured criteria merged cleanly with default role categories."""
    rows = conn.execute(
        """
        SELECT * FROM evaluation_criteria_templates
         WHERE is_active = 1
           AND (
             scope_type = 'global'
             OR (scope_type = 'job' AND job_master_id = ?)
             OR (scope_type = 'round' AND workflow_round_id = ?)
           )
         ORDER BY
           CASE scope_type WHEN 'round' THEN 1 WHEN 'job' THEN 2 ELSE 3 END,
           id ASC
        """,
        (job_master_id, workflow_round_id),
    ).fetchall()

    overrides: Dict[str, Dict[str, Any]] = {}
    custom_items: List[Dict[str, Any]] = []
    for r in rows:
        item = {
            "id": r["id"],
            "scope_type": r["scope_type"],
            "job_master_id": r["job_master_id"],
            "workflow_round_id": r["workflow_round_id"],
            "category_key": r["category_key"],
            "label": r["label"],
            "description": r["description"] or "",
            "evaluation_mode": r["evaluation_mode"] or "numeric_rating",
            "weight": float(r["weight"] or 0),
            "is_required": bool(r["is_required"]),
            "is_builtin": r["category_key"] in BUILTIN_CATEGORY_KEYS,
        }
        if item["is_builtin"] and item["category_key"] not in overrides:
            overrides[item["category_key"]] = item
        elif not item["is_builtin"]:
            if not any(c["category_key"] == item["category_key"] for c in custom_items):
                custom_items.append(item)

    result: List[Dict[str, Any]] = []
    for base in DEFAULT_EVALUATION_CATEGORIES:
        merged = dict(base)
        if base["category_key"] in overrides:
            ov = overrides[base["category_key"]]
            merged.update(
                {
                    "id": ov["id"],
                    "label": ov["label"],
                    "description": ov["description"],
                    "evaluation_mode": ov["evaluation_mode"],
                    "weight": ov["weight"],
                    "is_required": ov["is_required"],
                }
            )
        result.append(merged)
    result.extend(custom_items)
    return result


def list_evaluation_criteria(
    *,
    job_master_id: Optional[int] = None,
    workflow_round_id: Optional[int] = None,
    include_inactive: bool = False,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    clauses = ["1=1"]
    params: List[Any] = []
    if not include_inactive:
        clauses.append("is_active = 1")
    if job_master_id is not None:
        clauses.append("(scope_type = 'global' OR job_master_id = ?)")
        params.append(job_master_id)
    if workflow_round_id is not None:
        clauses.append("(scope_type = 'global' OR workflow_round_id = ?)")
        params.append(workflow_round_id)
    rows = conn.execute(
        f"SELECT * FROM evaluation_criteria_templates WHERE {' AND '.join(clauses)} ORDER BY id DESC",
        tuple(params),
    ).fetchall()
    conn.close()
    items = []
    for r in rows:
        d = dict(r)
        d["is_required"] = bool(d["is_required"])
        d["is_active"] = bool(d["is_active"])
        items.append(d)
    return items


def upsert_evaluation_criterion(
    *,
    criterion_id: Optional[int] = None,
    scope_type: str = "global",
    job_master_id: Optional[int] = None,
    workflow_round_id: Optional[int] = None,
    category_key: Optional[str] = None,
    label: str,
    description: str = "",
    evaluation_mode: str = "numeric_rating",
    weight: float = 20.0,
    is_required: bool = False,
    is_active: bool = True,
    actor_user_id: str,
) -> Dict[str, Any]:
    uid = _require_user_id(actor_user_id)
    cleaned_label = (label or "").strip()
    if not cleaned_label:
        raise ValueError("Evaluation criterion label is required.")
    cleaned_scope = (scope_type or "global").strip().lower()
    if cleaned_scope not in ("global", "job", "round"):
        raise ValueError("scope_type must be global, job, or round.")
    cleaned_mode = (evaluation_mode or "numeric_rating").strip().lower()
    if cleaned_mode not in ("numeric_rating", "qualitative"):
        raise ValueError("evaluation_mode must be numeric_rating or qualitative.")
    cleaned_weight = float(weight or 0.0)
    if cleaned_weight < 0 or cleaned_weight > 100:
        raise ValueError("Weight must be between 0 and 100.")
    key = (category_key or "").strip() or re.sub(r"[^a-z0-9]+", "_", cleaned_label.lower()).strip("_")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        if criterion_id:
            existing = cur.execute(
                "SELECT id FROM evaluation_criteria_templates WHERE id = ?",
                (criterion_id,),
            ).fetchone()
            if not existing:
                return {}
            cur.execute(
                """
                UPDATE evaluation_criteria_templates
                   SET scope_type = ?,
                       job_master_id = ?,
                       workflow_round_id = ?,
                       category_key = ?,
                       label = ?,
                       description = ?,
                       evaluation_mode = ?,
                       weight = ?,
                       is_required = ?,
                       is_active = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (
                    cleaned_scope,
                    job_master_id if cleaned_scope == "job" else None,
                    workflow_round_id if cleaned_scope == "round" else None,
                    key,
                    cleaned_label,
                    (description or "").strip(),
                    cleaned_mode,
                    cleaned_weight,
                    1 if is_required else 0,
                    1 if is_active else 0,
                    criterion_id,
                ),
            )
            target_id = criterion_id
        else:
            cur.execute(
                """
                INSERT INTO evaluation_criteria_templates (
                    scope_type, job_master_id, workflow_round_id, category_key,
                    label, description, evaluation_mode, weight, is_required, is_active, created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cleaned_scope,
                    job_master_id if cleaned_scope == "job" else None,
                    workflow_round_id if cleaned_scope == "round" else None,
                    key,
                    cleaned_label,
                    (description or "").strip(),
                    cleaned_mode,
                    cleaned_weight,
                    1 if is_required else 0,
                    1 if is_active else 0,
                    uid,
                ),
            )
            target_id = int(cur.lastrowid)
        conn.commit()
        row = conn.execute(
            "SELECT * FROM evaluation_criteria_templates WHERE id = ?",
            (target_id,),
        ).fetchone()
        out = dict(row)
        out["is_required"] = bool(out["is_required"])
        out["is_active"] = bool(out["is_active"])
        return out
    finally:
        conn.close()


def delete_evaluation_criterion(criterion_id: int) -> bool:
    conn = get_db_connection()
    cur = conn.execute(
        "DELETE FROM evaluation_criteria_templates WHERE id = ?",
        (criterion_id,),
    )
    conn.commit()
    deleted = cur.rowcount > 0
    conn.close()
    return deleted


def _validate_rating_opt(value: Any, field_label: str) -> Optional[int]:
    if value is None or value == "":
        return None
    try:
        num = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field_label} must be an integer between 1 and 5.") from exc
    if num < 1 or num > 5:
        raise ValueError(f"{field_label} must be between 1 and 5.")
    return num


def _normalize_feedback_payload(
    payload: Dict[str, Any],
    *,
    round_info: Dict[str, Any],
    categories: List[Dict[str, Any]],
    is_final_submit: bool,
) -> Dict[str, Any]:
    overall_rating = _validate_rating_opt(payload.get("overall_rating"), "Overall Rating")
    technical_rating = _validate_rating_opt(payload.get("technical_rating"), "Technical / Role-Specific Rating")
    communication_rating = _validate_rating_opt(payload.get("communication_rating"), "Communication Rating")
    problem_solving_rating = _validate_rating_opt(payload.get("problem_solving_rating"), "Problem-Solving Rating")
    experience_rating = _validate_rating_opt(payload.get("experience_rating"), "Relevant Experience Rating")
    professionalism_rating = _validate_rating_opt(payload.get("professionalism_rating"), "Professionalism Rating")

    custom_ratings: List[Dict[str, Any]] = []
    raw_custom = payload.get("custom_category_ratings") or []
    if not isinstance(raw_custom, list):
        raise ValueError("custom_category_ratings must be a list.")
    for item in raw_custom:
        if not isinstance(item, dict):
            continue
        key = str(item.get("category_key") or "").strip()
        label = str(item.get("label") or key).strip()
        mode = str(item.get("evaluation_mode") or "numeric_rating").strip()
        rating = _validate_rating_opt(item.get("rating"), label or "Criterion rating")
        obs = str(item.get("observation") or "").strip()
        weight = float(item.get("weight") or 0)
        custom_ratings.append(
            {
                "category_key": key,
                "label": label,
                "evaluation_mode": mode,
                "weight": weight,
                "rating": rating,
                "observation": obs,
            }
        )

    skill_evals: List[Dict[str, Any]] = []
    raw_skills = payload.get("skill_evaluations") or []
    if not isinstance(raw_skills, list):
        raise ValueError("skill_evaluations must be a list.")
    for sk in raw_skills:
        if not isinstance(sk, dict):
            continue
        sname = str(sk.get("skill_name") or "").strip()
        if not sname:
            continue
        srating = _validate_rating_opt(sk.get("rating"), f"Skill '{sname}' rating")
        skill_evals.append(
            {
                "skill_name": sname,
                "category": str(sk.get("category") or "required").strip(),
                "evaluation_mode": str(sk.get("evaluation_mode") or "numeric_rating").strip(),
                "rating": srating,
                "observation": str(sk.get("observation") or "").strip(),
            }
        )

    next_steps = str(payload.get("recommended_next_steps") or "").strip()
    if next_steps and next_steps not in RECOMMENDED_NEXT_STEPS_OPTIONS:
        raise ValueError(
            f"Invalid Recommended Next Steps '{next_steps}'. Must be one of: {', '.join(RECOMMENDED_NEXT_STEPS_OPTIONS)}."
        )

    allowed_decisions = list(round_info.get("decision_options") or WORKFLOW_DECISION_OPTIONS)
    decision = str(payload.get("decision") or "").strip()
    if decision:
        matched_dec = next((d for d in allowed_decisions if d.lower() == decision.lower()), None)
        if not matched_dec:
            raise ValueError(
                f"Decision '{decision}' is not enabled for this round. Allowed options: {', '.join(allowed_decisions)}."
            )
        decision = matched_dec

    raw_fb_mode = payload.get("feedback_mode")
    explicit_fb_mode: Optional[str] = None
    if raw_fb_mode is not None and str(raw_fb_mode).strip() != "":
        explicit_fb_mode = str(raw_fb_mode).strip().lower()
        if explicit_fb_mode not in ("short", "detailed"):
            raise ValueError("Invalid feedback_mode. Must be 'short' or 'detailed'.")
    stored_fb_mode = explicit_fb_mode or "detailed"

    written = {
        "key_strengths": str(payload.get("key_strengths") or "").strip(),
        "areas_of_improvement": str(payload.get("areas_of_improvement") or "").strip(),
        "technical_observations": str(payload.get("technical_observations") or "").strip(),
        "communication_observations": str(payload.get("communication_observations") or "").strip(),
        "experience_observations": str(payload.get("experience_observations") or "").strip(),
        "concerns_risks": str(payload.get("concerns_risks") or "").strip(),
        "questions_asked": str(payload.get("questions_asked") or "").strip(),
        "candidate_responses": str(payload.get("candidate_responses") or "").strip(),
        "supporting_evidence": str(payload.get("supporting_evidence") or "").strip(),
        "additional_comments": str(payload.get("additional_comments") or "").strip(),
    }

    disagreement_reason = str(payload.get("score_decision_disagreement_reason") or "").strip()

    # Compute weighted numerical score if numeric categories exist
    core_map = {
        "technical_rating": technical_rating,
        "problem_solving_rating": problem_solving_rating,
        "experience_rating": experience_rating,
        "communication_rating": communication_rating,
        "professionalism_rating": professionalism_rating,
    }
    custom_rating_map = {c["category_key"]: c.get("rating") for c in custom_ratings}

    weighted_num = 0.0
    weighted_den = 0.0
    for cat in categories:
        if cat.get("evaluation_mode") != "numeric_rating":
            continue
        w = float(cat.get("weight") or 0.0)
        if w <= 0:
            continue
        ckey = cat["category_key"]
        val = core_map.get(ckey) if ckey in core_map else custom_rating_map.get(ckey)
        if val is not None:
            weighted_num += float(val) * w
            weighted_den += 5.0 * w

    calculated_score: Optional[float] = None
    if weighted_den > 0:
        calculated_score = round((weighted_num / weighted_den) * 100.0, 1)
    elif overall_rating is not None:
        calculated_score = round((float(overall_rating) / 5.0) * 100.0, 1)

    threshold = round_info.get("min_passing_score")
    scoring_enabled = bool(round_info.get("scoring_enabled")) or (threshold is not None)
    meets_passing: Optional[bool] = None
    if threshold is not None and calculated_score is not None:
        meets_passing = bool(calculated_score >= float(threshold))

    if is_final_submit:
        if explicit_fb_mode == "short":
            if overall_rating is None:
                raise ValueError("Overall Rating (1–5) is required for Short Feedback.")
            if not written["key_strengths"]:
                raise ValueError("Key Strengths is required for Short Feedback.")
            if not next_steps:
                raise ValueError("Overall Recommendation is required for Short Feedback.")
            if bool(round_info.get("decision_mandatory", True)) and not decision:
                raise ValueError("Final Round Decision is required before submitting feedback.")
        elif explicit_fb_mode == "detailed":
            if overall_rating is None:
                raise ValueError("Overall Rating (1–5) is required for Detailed Feedback.")
            missing_cats = []
            for cat in categories:
                if cat.get("evaluation_mode") == "numeric_rating" and bool(cat.get("is_required", True)):
                    ckey = cat["category_key"]
                    cval = core_map.get(ckey) if ckey in core_map else custom_rating_map.get(ckey)
                    if cval is None:
                        missing_cats.append(cat.get("label") or ckey)
            if not categories:
                for ckey, clbl in (
                    ("technical_rating", "Technical / Role-Specific"),
                    ("communication_rating", "Communication"),
                    ("problem_solving_rating", "Problem-Solving"),
                    ("experience_rating", "Relevant Experience"),
                    ("professionalism_rating", "Professionalism"),
                ):
                    if core_map.get(ckey) is None:
                        missing_cats.append(clbl)
            if missing_cats:
                raise ValueError(
                    f"Detailed Feedback requires ratings for: {', '.join(missing_cats)}."
                )
            if not written["key_strengths"]:
                raise ValueError("Key Strengths is required for Detailed Feedback.")
            if not written["areas_of_improvement"]:
                raise ValueError("Weaknesses / Skill Gaps is required for Detailed Feedback.")
            if not (
                written["technical_observations"]
                or written["communication_observations"]
                or written["experience_observations"]
            ):
                raise ValueError(
                    "Detailed Observations (Technical, Communication, or Relevant Experience) are required for Detailed Feedback."
                )
            if not written["supporting_evidence"]:
                raise ValueError("Supporting Evidence and Examples is required for Detailed Feedback.")
            if not next_steps:
                raise ValueError("Interviewer Recommendation is required for Detailed Feedback.")
            if bool(round_info.get("decision_mandatory", True)) and not decision:
                raise ValueError("Final Round Decision is required before submitting feedback.")
        else:
            if bool(round_info.get("decision_mandatory", True)) and not decision:
                raise ValueError("Overall interview decision is required before submitting feedback.")

            if bool(round_info.get("written_feedback_mandatory", True)):
                has_written = any(
                    written[k]
                    for k in (
                        "key_strengths",
                        "areas_of_improvement",
                        "technical_observations",
                        "communication_observations",
                        "experience_observations",
                        "supporting_evidence",
                        "additional_comments",
                    )
                )
                if not has_written:
                    raise ValueError("Detailed written feedback is required for this interview round.")

            if scoring_enabled and calculated_score is None:
                raise ValueError("At least Overall Rating or category ratings are required when numerical scoring is enabled.")

        if meets_passing is not None and decision:
            disagrees = (meets_passing and decision == "Fail") or (not meets_passing and decision == "Pass")
            if disagrees and not disagreement_reason:
                raise ValueError(
                    "Your decision disagrees with the configured minimum passing score. Please provide an explanation."
                )

    return {
        "feedback_mode": stored_fb_mode,
        "overall_rating": overall_rating,
        "technical_rating": technical_rating,
        "communication_rating": communication_rating,
        "problem_solving_rating": problem_solving_rating,
        "experience_rating": experience_rating,
        "professionalism_rating": professionalism_rating,
        "custom_category_ratings": custom_ratings,
        "skill_evaluations": skill_evals,
        **written,
        "recommended_next_steps": next_steps,
        "decision": decision,
        "calculated_score": calculated_score if (scoring_enabled or calculated_score is not None) else None,
        "passing_score_threshold": float(threshold) if threshold is not None else None,
        "meets_passing_score": meets_passing,
        "score_decision_disagreement_reason": disagreement_reason,
    }


def _recompute_round_feedback_summary_tx(cur: sqlite3.Cursor, round_instance_id: int) -> Dict[str, Any]:
    """Recalculate conflict flags & HR review status without overriding individual decisions."""
    iv_rows = cur.execute(
        "SELECT interviewer_user_id, interviewer_name FROM interview_round_interviewers WHERE interview_round_id = ?",
        (round_instance_id,),
    ).fetchall()
    fb_rows = cur.execute(
        "SELECT id, interviewer_user_id, status, decision FROM interview_feedback WHERE interview_round_id = ?",
        (round_instance_id,),
    ).fetchall()

    submitted_rows = [r for r in fb_rows if r["status"] in ("Submitted", "Resubmitted")]
    revision_rows = [r for r in fb_rows if r["status"] == "Revision Requested"]
    decisions = {r["decision"].strip() for r in submitted_rows if (r["decision"] or "").strip()}
    has_conflict = len(decisions) > 1

    if has_conflict:
        review_status = "Conflict Flagged"
    elif revision_rows:
        review_status = "Revision Requested"
    elif iv_rows and len(submitted_rows) >= len(iv_rows):
        review_status = "Submitted"
    elif submitted_rows:
        review_status = "In Review"
    else:
        review_status = "Pending Review"

    cur.execute(
        """
        UPDATE candidate_interview_rounds
           SET hr_review_status = ?,
               has_conflicting_decisions = ?,
               feedback_summary_updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (review_status, 1 if has_conflict else 0, round_instance_id),
    )

    return {
        "hr_review_status": review_status,
        "has_conflicting_decisions": has_conflict,
        "distinct_decisions": sorted(decisions),
        "expected_count": len(iv_rows),
        "submitted_count": len(submitted_rows),
    }


def _build_dynamic_job_skills(round_info: Dict[str, Any]) -> List[Dict[str, str]]:
    skills: List[Dict[str, str]] = []
    seen = set()
    for sk in round_info.get("job_required_skills") or []:
        cleaned = str(sk or "").strip()
        if cleaned and cleaned.lower() not in seen:
            seen.add(cleaned.lower())
            skills.append({"skill_name": cleaned, "category": "required"})
    for sk in round_info.get("job_preferred_skills") or []:
        cleaned = str(sk or "").strip()
        if cleaned and cleaned.lower() not in seen:
            seen.add(cleaned.lower())
            skills.append({"skill_name": cleaned, "category": "preferred"})
    return skills


def get_round_feedback_context(
    round_instance_id: int,
    *,
    actor_user_id: str,
    can_review_feedback: bool = False,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    row = conn.execute(
        f"{_round_detail_select()} WHERE cir.id = ? AND c.user_id IS NOT NULL",
        (round_instance_id,),
    ).fetchone()
    if not row:
        conn.close()
        return None

    inv_map = _fetch_round_interviewers_map(conn, [round_instance_id])
    interviewers = inv_map.get(round_instance_id, [])
    assigned_uids = {iv["interviewer_user_id"] for iv in interviewers}
    is_assigned = uid in assigned_uids
    if not can_review_feedback and not is_assigned:
        conn.close()
        raise PermissionError("Access denied: you may only access feedback for your assigned interviews.")

    round_info = _hydrate_round_instance_row(row, interviewers)
    _enrich_round_eval_fields(round_info)

    categories = _fetch_applicable_criteria(
        conn,
        job_master_id=round_info.get("job_master_id"),
        workflow_round_id=round_info.get("workflow_round_id"),
    )
    dynamic_skills = _build_dynamic_job_skills(round_info)

    my_row = conn.execute(
        "SELECT * FROM interview_feedback WHERE interview_round_id = ? AND interviewer_user_id = ?",
        (round_instance_id, uid),
    ).fetchone()
    my_feedback = None
    if my_row:
        rev_rows = conn.execute(
            "SELECT * FROM interview_feedback_revisions WHERE feedback_id = ? ORDER BY id DESC",
            (my_row["id"],),
        ).fetchall()
        my_feedback = _hydrate_feedback_row(my_row, [_hydrate_revision_row(rv) for rv in rev_rows])

    all_feedbacks: List[Dict[str, Any]] = []
    if can_review_feedback:
        all_rows = conn.execute(
            "SELECT * FROM interview_feedback WHERE interview_round_id = ? ORDER BY id ASC",
            (round_instance_id,),
        ).fetchall()
        for fr in all_rows:
            revs = conn.execute(
                "SELECT * FROM interview_feedback_revisions WHERE feedback_id = ? ORDER BY id DESC",
                (fr["id"],),
            ).fetchall()
            all_feedbacks.append(_hydrate_feedback_row(fr, [_hydrate_revision_row(rv) for rv in revs]))
        submitted_uids = {
            fr["interviewer_user_id"]
            for fr in all_rows
            if fr["status"] in ("Submitted", "Resubmitted")
        }
    else:
        sub_only = conn.execute(
            "SELECT interviewer_user_id, status FROM interview_feedback WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        submitted_uids = {
            r["interviewer_user_id"] for r in sub_only if r["status"] in ("Submitted", "Resubmitted")
        }

    pending_interviewers = [
        iv for iv in interviewers if iv["interviewer_user_id"] not in submitted_uids
    ]

    conn.close()
    return {
        "round": round_info,
        "is_assigned_interviewer": is_assigned,
        "can_review_feedback": can_review_feedback,
        "categories": categories,
        "dynamic_skills": dynamic_skills,
        "rating_scale": RATING_SCALE_LABELS,
        "decision_descriptions": DECISION_DESCRIPTIONS,
        "next_steps_options": list(RECOMMENDED_NEXT_STEPS_OPTIONS),
        "my_feedback": my_feedback,
        "all_feedbacks": all_feedbacks if can_review_feedback else None,
        "submission_progress": {
            "expected_count": len(interviewers),
            "submitted_count": len(submitted_uids),
            "pending_interviewers": pending_interviewers if can_review_feedback else [],
            "has_conflicting_decisions": bool(round_info.get("has_conflicting_decisions")),
        },
    }


def _upsert_feedback_tx(
    round_instance_id: int,
    *,
    payload: Dict[str, Any],
    actor_user_id: str,
    actor_name: str,
    actor_email: str = "",
    is_final_submit: bool,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        row = cur.execute(
            f"{_round_detail_select()} WHERE cir.id = ? AND c.user_id IS NOT NULL",
            (round_instance_id,),
        ).fetchone()
        if not row:
            conn.rollback()
            return None

        inv_rows = cur.execute(
            "SELECT interviewer_user_id, interviewer_name, interviewer_email FROM interview_round_interviewers WHERE interview_round_id = ?",
            (round_instance_id,),
        ).fetchall()
        inv_list = [dict(r) for r in inv_rows]
        if uid not in {iv["interviewer_user_id"] for iv in inv_list}:
            raise PermissionError("Access denied: you may only submit feedback for your own assigned interviews.")

        if row["status"] == "Cancelled":
            raise ValueError("Cannot save or submit feedback for a cancelled interview round.")

        existing = cur.execute(
            "SELECT * FROM interview_feedback WHERE interview_round_id = ? AND interviewer_user_id = ?",
            (round_instance_id, uid),
        ).fetchone()

        if existing and existing["status"] in ("Submitted", "Resubmitted"):
            raise FileExistsError(
                "Final feedback has already been submitted and is locked. Request an HR revision to make updates."
            )

        round_info = _hydrate_round_instance_row(row, inv_list)
        categories = _fetch_applicable_criteria(
            conn,
            job_master_id=round_info.get("job_master_id"),
            workflow_round_id=round_info.get("workflow_round_id"),
        )
        normalized = _normalize_feedback_payload(
            payload,
            round_info=round_info,
            categories=categories,
            is_final_submit=is_final_submit,
        )

        was_revision_requested = bool(existing and existing["status"] == "Revision Requested")
        prev_snapshot = _hydrate_feedback_row(existing) if existing else {}

        if is_final_submit:
            next_status = "Resubmitted" if was_revision_requested else "Submitted"
            next_rev_count = (int(existing["revision_count"] or 0) if existing else 0) + (
                1 if was_revision_requested else 0
            )
            action_name = "resubmitted" if was_revision_requested else "submitted"
        else:
            next_status = "Revision Requested" if was_revision_requested else "Draft"
            next_rev_count = int(existing["revision_count"] or 0) if existing else 0
            action_name = "draft_saved"

        iv_entry = next((iv for iv in inv_list if iv["interviewer_user_id"] == uid), {})
        resolved_name = (actor_name or iv_entry.get("interviewer_name") or uid).strip()
        resolved_email = (actor_email or iv_entry.get("interviewer_email") or "").strip()

        meets_db = (
            None
            if normalized["meets_passing_score"] is None
            else (1 if normalized["meets_passing_score"] else 0)
        )

        if existing:
            cur.execute(
                """
                UPDATE interview_feedback
                   SET interviewer_name = ?,
                       interviewer_email = ?,
                       status = ?,
                       feedback_mode = ?,
                       overall_rating = ?,
                       technical_rating = ?,
                       communication_rating = ?,
                       problem_solving_rating = ?,
                       experience_rating = ?,
                       professionalism_rating = ?,
                       custom_category_ratings_json = ?,
                       skill_evaluations_json = ?,
                       key_strengths = ?,
                       areas_of_improvement = ?,
                       technical_observations = ?,
                       communication_observations = ?,
                       experience_observations = ?,
                       concerns_risks = ?,
                       questions_asked = ?,
                       candidate_responses = ?,
                       supporting_evidence = ?,
                       additional_comments = ?,
                       recommended_next_steps = ?,
                       decision = ?,
                       calculated_score = ?,
                       passing_score_threshold = ?,
                       meets_passing_score = ?,
                       score_decision_disagreement_reason = ?,
                       revision_count = ?,
                       submitted_at = CASE
                           WHEN ? IN ('Submitted', 'Resubmitted') AND submitted_at IS NULL THEN CURRENT_TIMESTAMP
                           ELSE submitted_at
                       END,
                       resubmitted_at = CASE
                           WHEN ? = 'Resubmitted' THEN CURRENT_TIMESTAMP
                           ELSE resubmitted_at
                       END,
                       last_saved_at = CURRENT_TIMESTAMP,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (
                    resolved_name,
                    resolved_email,
                    next_status,
                    normalized["feedback_mode"],
                    normalized["overall_rating"],
                    normalized["technical_rating"],
                    normalized["communication_rating"],
                    normalized["problem_solving_rating"],
                    normalized["experience_rating"],
                    normalized["professionalism_rating"],
                    json.dumps(normalized["custom_category_ratings"]),
                    json.dumps(normalized["skill_evaluations"]),
                    normalized["key_strengths"],
                    normalized["areas_of_improvement"],
                    normalized["technical_observations"],
                    normalized["communication_observations"],
                    normalized["experience_observations"],
                    normalized["concerns_risks"],
                    normalized["questions_asked"],
                    normalized["candidate_responses"],
                    normalized["supporting_evidence"],
                    normalized["additional_comments"],
                    normalized["recommended_next_steps"],
                    normalized["decision"],
                    normalized["calculated_score"],
                    normalized["passing_score_threshold"],
                    meets_db,
                    normalized["score_decision_disagreement_reason"],
                    next_rev_count,
                    next_status,
                    next_status,
                    existing["id"],
                ),
            )
            feedback_id = int(existing["id"])
        else:
            cur.execute(
                """
                INSERT INTO interview_feedback (
                    interview_round_id, process_id, candidate_id, job_id, job_master_id,
                    interviewer_user_id, interviewer_name, interviewer_email, status, feedback_mode,
                    overall_rating, technical_rating, communication_rating,
                    problem_solving_rating, experience_rating, professionalism_rating,
                    custom_category_ratings_json, skill_evaluations_json,
                    key_strengths, areas_of_improvement, technical_observations,
                    communication_observations, experience_observations, concerns_risks,
                    questions_asked, candidate_responses, supporting_evidence, additional_comments,
                    recommended_next_steps, decision, calculated_score,
                    passing_score_threshold, meets_passing_score,
                    score_decision_disagreement_reason, revision_count,
                    submitted_at, last_saved_at
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?,
                    ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?,
                    CASE WHEN ? IN ('Submitted', 'Resubmitted') THEN CURRENT_TIMESTAMP ELSE NULL END,
                    CURRENT_TIMESTAMP
                )
                """,
                (
                    round_instance_id,
                    row["process_id"],
                    row["candidate_id"],
                    row["job_id"],
                    row["job_master_id"],
                    uid,
                    resolved_name,
                    resolved_email,
                    next_status,
                    normalized["feedback_mode"],
                    normalized["overall_rating"],
                    normalized["technical_rating"],
                    normalized["communication_rating"],
                    normalized["problem_solving_rating"],
                    normalized["experience_rating"],
                    normalized["professionalism_rating"],
                    json.dumps(normalized["custom_category_ratings"]),
                    json.dumps(normalized["skill_evaluations"]),
                    normalized["key_strengths"],
                    normalized["areas_of_improvement"],
                    normalized["technical_observations"],
                    normalized["communication_observations"],
                    normalized["experience_observations"],
                    normalized["concerns_risks"],
                    normalized["questions_asked"],
                    normalized["candidate_responses"],
                    normalized["supporting_evidence"],
                    normalized["additional_comments"],
                    normalized["recommended_next_steps"],
                    normalized["decision"],
                    normalized["calculated_score"],
                    normalized["passing_score_threshold"],
                    meets_db,
                    normalized["score_decision_disagreement_reason"],
                    next_rev_count,
                    next_status,
                ),
            )
            feedback_id = int(cur.lastrowid)

        new_row = cur.execute("SELECT * FROM interview_feedback WHERE id = ?", (feedback_id,)).fetchone()
        new_snapshot = _hydrate_feedback_row(new_row)

        cur.execute(
            """
            INSERT INTO interview_feedback_revisions (
                feedback_id, interview_round_id, candidate_id, interviewer_user_id,
                interviewer_name, revision_number, action, previous_snapshot_json,
                new_snapshot_json, reason, actor_user_id, actor_name
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                feedback_id,
                round_instance_id,
                row["candidate_id"],
                uid,
                resolved_name,
                next_rev_count,
                action_name,
                json.dumps(prev_snapshot),
                json.dumps(new_snapshot),
                "",
                uid,
                resolved_name,
            ),
        )

        if is_final_submit:
            summary_state = _recompute_round_feedback_summary_tx(cur, round_instance_id)
            cand_name = round_info.get("candidate_name") or "Candidate"
            rname = round_info.get("round_name") or "Interview"
            ev_type = "feedback_resubmitted" if action_name == "resubmitted" else "feedback_submitted"
            ev_title = (
                f"Feedback Revised & Resubmitted: {cand_name}"
                if action_name == "resubmitted"
                else f"Feedback Submitted: {cand_name}"
            )
            _create_notifications_tx(
                cur,
                event_type=ev_type,
                title=ev_title,
                message=f"{resolved_name} submitted feedback ({normalized['decision'] or 'Recorded'}) for {rname}.",
                candidate_id=row["candidate_id"],
                interview_round_id=round_instance_id,
                interviewer_user_ids=[],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
            )

            if summary_state["has_conflicting_decisions"]:
                decs = ", ".join(summary_state["distinct_decisions"])
                _create_notifications_tx(
                    cur,
                    event_type="conflicting_interviewer_decisions",
                    title=f"Conflicting Interview Decisions: {cand_name}",
                    message=f"{rname} has conflicting interviewer decisions ({decs}). HR review is required.",
                    candidate_id=row["candidate_id"],
                    interview_round_id=round_instance_id,
                    interviewer_user_ids=[],
                    actor_user_id=uid,
                    include_hr=True,
                    include_actor=False,
                    deduplicate_unread=True,
                )
                _create_notifications_tx(
                    cur,
                    event_type="hr_review_required",
                    title=f"HR Review Required: {cand_name}",
                    message=f"{rname} is flagged for HR review due to differing panel decisions.",
                    candidate_id=row["candidate_id"],
                    interview_round_id=round_instance_id,
                    interviewer_user_ids=[],
                    actor_user_id=uid,
                    include_hr=True,
                    include_actor=False,
                    deduplicate_unread=True,
                )

            # Part 7: Initiate approval workflow for this submitted feedback when configured
            _initiate_feedback_approval_tx(
                cur,
                round_instance_id=round_instance_id,
                feedback_id=feedback_id,
                round_row=row,
                interviewer_user_id=uid,
                interviewer_name=resolved_name,
            )

            _safe_log_audit_tx(
                cur,
                category="Workflow / Interview",
                action=ev_type,
                entity_type="interview_feedback",
                entity_id=feedback_id,
                actor_user_id=uid,
                actor_name=resolved_name,
                reason=f"{resolved_name} submitted feedback ({normalized['decision'] or 'Recorded'}) for {rname}",
                candidate_id=row["candidate_id"],
                job_master_id=round_info.get("job_master_id"),
                new_value={"decision": normalized["decision"], "rating": normalized.get("overall_rating"), "feedback_mode": normalized.get("feedback_mode")},
            )
            _safe_log_timeline_tx(
                cur,
                candidate_id=row["candidate_id"],
                job_master_id=round_info.get("job_master_id"),
                job_title_snapshot=round_info.get("job_title") or "",
                interview_round_id=round_instance_id,
                round_name=rname,
                event_type=ev_type,
                event_title=ev_title,
                description=f"{resolved_name} recorded decision '{normalized['decision'] or 'Submitted'}' on {rname}",
                status=normalized["decision"] or "Submitted",
                source="User",
                actor_user_id=uid,
                actor_name=resolved_name,
                related_entity_type="interview_feedback",
                related_entity_id=feedback_id,
                target_screen="feedback-review",
            )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_round_feedback_context(
        round_instance_id,
        actor_user_id=uid,
        can_review_feedback=False,
    )


def save_interview_feedback_draft(
    round_instance_id: int,
    *,
    payload: Dict[str, Any],
    actor_user_id: str,
    actor_name: str,
    actor_email: str = "",
) -> Optional[Dict[str, Any]]:
    return _upsert_feedback_tx(
        round_instance_id,
        payload=payload,
        actor_user_id=actor_user_id,
        actor_name=actor_name,
        actor_email=actor_email,
        is_final_submit=False,
    )


def submit_interview_feedback(
    round_instance_id: int,
    *,
    payload: Dict[str, Any],
    actor_user_id: str,
    actor_name: str,
    actor_email: str = "",
) -> Optional[Dict[str, Any]]:
    return _upsert_feedback_tx(
        round_instance_id,
        payload=payload,
        actor_user_id=actor_user_id,
        actor_name=actor_name,
        actor_email=actor_email,
        is_final_submit=True,
    )


def request_feedback_revision(
    feedback_id: int,
    *,
    reason: str,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_reason = (reason or "").strip()
    if not cleaned_reason:
        raise ValueError("A mandatory reason is required to request a feedback revision.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        fb_row = cur.execute(
            """
            SELECT f.*, c.name AS candidate_name, cir.round_name AS round_name
              FROM interview_feedback f
              JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
              JOIN candidates c ON c.id = f.candidate_id
             WHERE f.id = ? AND c.user_id IS NOT NULL
            """,
            (feedback_id,),
        ).fetchone()
        if not fb_row:
            conn.rollback()
            return None

        if fb_row["status"] not in ("Submitted", "Resubmitted"):
            raise ValueError("Only submitted feedback can be sent back for revision.")

        prev_snapshot = _hydrate_feedback_row(fb_row)
        cur.execute(
            """
            UPDATE interview_feedback
               SET status = 'Revision Requested',
                   revision_requested_by = ?,
                   revision_requested_by_name = ?,
                   revision_requested_at = CURRENT_TIMESTAMP,
                   revision_reason = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (uid, actor_name or uid, cleaned_reason, feedback_id),
        )
        new_row = cur.execute("SELECT * FROM interview_feedback WHERE id = ?", (feedback_id,)).fetchone()
        new_snapshot = _hydrate_feedback_row(new_row)

        cur.execute(
            """
            INSERT INTO interview_feedback_revisions (
                feedback_id, interview_round_id, candidate_id, interviewer_user_id,
                interviewer_name, revision_number, action, previous_snapshot_json,
                new_snapshot_json, reason, actor_user_id, actor_name
            ) VALUES (?, ?, ?, ?, ?, ?, 'revision_requested', ?, ?, ?, ?, ?)
            """,
            (
                feedback_id,
                fb_row["interview_round_id"],
                fb_row["candidate_id"],
                fb_row["interviewer_user_id"],
                fb_row["interviewer_name"],
                int(fb_row["revision_count"] or 0),
                json.dumps(prev_snapshot),
                json.dumps(new_snapshot),
                cleaned_reason,
                uid,
                actor_name or uid,
            ),
        )

        _recompute_round_feedback_summary_tx(cur, fb_row["interview_round_id"])

        _create_notifications_tx(
            cur,
            event_type="feedback_revision_requested",
            title=f"Feedback Revision Requested: {fb_row['candidate_name']}",
            message=f"{actor_name or 'HR'} requested a revision for {fb_row['round_name']}. Reason: {cleaned_reason}",
            candidate_id=fb_row["candidate_id"],
            interview_round_id=fb_row["interview_round_id"],
            interviewer_user_ids=[fb_row["interviewer_user_id"]],
            actor_user_id=uid,
            include_hr=False,
            include_actor=False,
        )
        _safe_log_audit_tx(
            cur,
            category="Approval",
            action="feedback_revision_requested",
            entity_type="interview_feedback",
            entity_id=feedback_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            reason=f"Revision requested for {fb_row['candidate_name']} ({fb_row['round_name']}): {cleaned_reason}",
            candidate_id=fb_row["candidate_id"],
        )
        _safe_log_timeline_tx(
            cur,
            candidate_id=fb_row["candidate_id"],
            interview_round_id=fb_row["interview_round_id"],
            round_name=fb_row["round_name"] or "",
            event_type="feedback_revision_requested",
            event_title=f"Feedback Revision Requested: {fb_row['round_name']}",
            description=f"{actor_name or 'HR'} requested revision. Reason: {cleaned_reason}",
            status="Revision Requested",
            source="User",
            actor_user_id=uid,
            actor_name=actor_name or uid,
            related_entity_type="interview_feedback",
            related_entity_id=feedback_id,
            target_screen="my-interviews",
        )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_feedback_detail(feedback_id, actor_user_id=uid, can_review_feedback=True)


def get_feedback_detail(
    feedback_id: int,
    *,
    actor_user_id: str,
    can_review_feedback: bool = False,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    row = conn.execute(
        """
        SELECT f.*, c.name AS candidate_name, c.email AS candidate_email,
               cir.round_name, cir.interview_type, cir.interview_date,
               COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
          FROM interview_feedback f
          JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
          JOIN candidate_interview_processes cip ON cip.id = f.process_id
          JOIN candidates c ON c.id = f.candidate_id
          LEFT JOIN job_masters jm ON jm.id = f.job_master_id
         WHERE f.id = ? AND c.user_id IS NOT NULL
        """,
        (feedback_id,),
    ).fetchone()
    if not row:
        conn.close()
        return None
    if not can_review_feedback and row["interviewer_user_id"] != uid:
        conn.close()
        raise PermissionError("Access denied: you may only view your own feedback.")
    rev_rows = conn.execute(
        "SELECT * FROM interview_feedback_revisions WHERE feedback_id = ? ORDER BY id DESC",
        (feedback_id,),
    ).fetchall()
    conn.close()
    return _hydrate_feedback_row(row, [_hydrate_revision_row(rv) for rv in rev_rows])


def _ensure_feedback_pending_notifications_tx(conn: sqlite3.Connection, actor_user_id: str) -> None:
    """Create deduplicated 'feedback_pending' alerts for completed rounds missing feedback."""
    rows = conn.execute(
        """
        SELECT cir.id AS interview_round_id, cir.candidate_id, cir.round_name,
               c.name AS candidate_name, iri.interviewer_user_id, iri.interviewer_name
          FROM candidate_interview_rounds cir
          JOIN interview_round_interviewers iri ON iri.interview_round_id = cir.id
          JOIN candidates c ON c.id = cir.candidate_id
          LEFT JOIN interview_feedback f
            ON f.interview_round_id = cir.id AND f.interviewer_user_id = iri.interviewer_user_id
         WHERE cir.status = 'Completed'
           AND (f.id IS NULL OR f.status IN ('Draft', 'Revision Requested'))
        """
    ).fetchall()
    if not rows:
        return
    cur = conn.cursor()
    for r in rows:
        _create_notifications_tx(
            cur,
            event_type="feedback_pending",
            title=f"Feedback Pending: {r['candidate_name']}",
            message=f"{r['interviewer_name'] or 'Interviewer'} has pending feedback for completed round {r['round_name']}.",
            candidate_id=r["candidate_id"],
            interview_round_id=r["interview_round_id"],
            interviewer_user_ids=[r["interviewer_user_id"]],
            actor_user_id=actor_user_id,
            include_hr=True,
            include_actor=False,
            deduplicate_unread=True,
        )
    conn.commit()


def list_hr_feedback_review(
    *,
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    round_name: Optional[str] = None,
    interviewer_user_id: Optional[str] = None,
    feedback_status: Optional[str] = None,
    decision: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    actor_user_id: str = "",
) -> Dict[str, Any]:
    conn = get_db_connection()
    if actor_user_id:
        _ensure_feedback_pending_notifications_tx(conn, actor_user_id)

    round_rows = conn.execute(
        f"""
        {_round_detail_select()}
         WHERE c.user_id IS NOT NULL
         ORDER BY cir.candidate_id DESC, cir.sequence_order ASC, cir.id ASC
        """
    ).fetchall()
    round_ids = [int(r["id"]) for r in round_rows]
    inv_map = _fetch_round_interviewers_map(conn, round_ids)

    fb_rows = conn.execute("SELECT * FROM interview_feedback ORDER BY id ASC").fetchall()
    fb_ids = [int(f["id"]) for f in fb_rows]
    rev_map: Dict[int, List[Dict[str, Any]]] = {fid: [] for fid in fb_ids}
    if fb_ids:
        placeholders = ",".join("?" for _ in fb_ids)
        rev_rows = conn.execute(
            f"SELECT * FROM interview_feedback_revisions WHERE feedback_id IN ({placeholders}) ORDER BY id DESC",
            tuple(fb_ids),
        ).fetchall()
        for rv in rev_rows:
            rev_map.setdefault(int(rv["feedback_id"]), []).append(_hydrate_revision_row(rv))

    fb_by_round: Dict[int, List[Dict[str, Any]]] = {}
    for fr in fb_rows:
        hydrated = _hydrate_feedback_row(fr, rev_map.get(int(fr["id"]), []))
        fb_by_round.setdefault(int(fr["interview_round_id"]), []).append(hydrated)
    conn.close()

    enriched_rounds: List[Dict[str, Any]] = []
    job_titles = set()
    round_names = set()
    interviewer_options: Dict[str, str] = {}

    for r in round_rows:
        rid = int(r["id"])
        interviewers = inv_map.get(rid, [])
        round_fb = fb_by_round.get(rid, [])
        if not interviewers and not round_fb:
            continue

        item = _hydrate_round_instance_row(r, interviewers)
        _enrich_round_eval_fields(item)
        fb_by_uid = {f["interviewer_user_id"]: f for f in round_fb}

        panel_entries: List[Dict[str, Any]] = []
        for iv in interviewers:
            uid_iv = iv["interviewer_user_id"]
            interviewer_options[uid_iv] = iv.get("interviewer_name") or iv.get("interviewer_email") or uid_iv
            existing_fb = fb_by_uid.get(uid_iv)
            panel_entries.append(
                {
                    "interviewer_user_id": uid_iv,
                    "interviewer_name": iv.get("interviewer_name") or iv.get("interviewer_email") or uid_iv,
                    "interviewer_email": iv.get("interviewer_email") or "",
                    "feedback": existing_fb,
                    "feedback_status": existing_fb["status"] if existing_fb else "Pending",
                    "overall_rating": existing_fb.get("overall_rating") if existing_fb else None,
                    "calculated_score": existing_fb.get("calculated_score") if existing_fb else None,
                    "decision": existing_fb.get("decision") if existing_fb else "",
                    "submitted_at": existing_fb.get("submitted_at") if existing_fb else None,
                }
            )
        # Preserve historical submitted feedback from any reassigned former panelist
        for f in round_fb:
            if f["interviewer_user_id"] not in {iv["interviewer_user_id"] for iv in interviewers}:
                interviewer_options[f["interviewer_user_id"]] = f.get("interviewer_name") or f["interviewer_user_id"]
                panel_entries.append(
                    {
                        "interviewer_user_id": f["interviewer_user_id"],
                        "interviewer_name": f.get("interviewer_name") or f["interviewer_user_id"],
                        "interviewer_email": f.get("interviewer_email") or "",
                        "feedback": f,
                        "feedback_status": f["status"],
                        "overall_rating": f.get("overall_rating"),
                        "calculated_score": f.get("calculated_score"),
                        "decision": f.get("decision") or "",
                        "submitted_at": f.get("submitted_at"),
                    }
                )

        submitted_entries = [p for p in panel_entries if p["feedback_status"] in ("Submitted", "Resubmitted")]
        pending_entries = [p for p in panel_entries if p["feedback_status"] in ("Pending", "Draft")]
        revision_entries = [p for p in panel_entries if p["feedback_status"] == "Revision Requested"]
        distinct_decisions = sorted({p["decision"] for p in submitted_entries if p["decision"]})
        has_conflict = len(distinct_decisions) > 1 or bool(item.get("has_conflicting_decisions"))
        is_incomplete = len(submitted_entries) < len(panel_entries)

        if item.get("job_title"):
            job_titles.add(item["job_title"])
        if item.get("round_name"):
            round_names.add(item["round_name"])

        enriched_rounds.append(
            {
                **item,
                "panel_entries": panel_entries,
                "feedbacks": round_fb,
                "submitted_count": len(submitted_entries),
                "expected_count": len(panel_entries),
                "pending_count": len(pending_entries),
                "revision_requested_count": len(revision_entries),
                "distinct_decisions": distinct_decisions,
                "has_conflicting_decisions": has_conflict,
                "is_incomplete": is_incomplete,
                "hr_review_status": (
                    "Conflict Flagged"
                    if has_conflict
                    else "Revision Requested"
                    if revision_entries
                    else "Submitted"
                    if not is_incomplete and submitted_entries
                    else "Incomplete"
                    if item.get("status") == "Completed" and is_incomplete
                    else item.get("hr_review_status") or "Pending Review"
                ),
            }
        )

    # Apply filters cleanly
    q_low = (q or "").strip().lower()
    jt_low = (job_title or "").strip().lower()
    rn_low = (round_name or "").strip().lower()
    iv_filt = (interviewer_user_id or "").strip()
    fs_filt = (feedback_status or "").strip()
    dec_filt = (decision or "").strip()

    filtered: List[Dict[str, Any]] = []
    for row in enriched_rounds:
        if q_low:
            hay = " ".join(
                [
                    row.get("candidate_name") or "",
                    row.get("candidate_email") or "",
                    row.get("job_title") or "",
                    row.get("round_name") or "",
                ]
            ).lower()
            if q_low not in hay:
                continue
        if jt_low and jt_low != "all" and (row.get("job_title") or "").lower() != jt_low:
            continue
        if rn_low and rn_low != "all" and (row.get("round_name") or "").lower() != rn_low:
            continue
        if iv_filt and iv_filt.lower() != "all":
            if not any(p["interviewer_user_id"] == iv_filt for p in row["panel_entries"]):
                continue
        if fs_filt and fs_filt.lower() != "all":
            if fs_filt == "Conflict Flagged":
                if not row["has_conflicting_decisions"]:
                    continue
            elif fs_filt == "Incomplete":
                if not row["is_incomplete"]:
                    continue
            elif not any(p["feedback_status"] == fs_filt for p in row["panel_entries"]):
                continue
        if dec_filt and dec_filt.lower() != "all":
            if dec_filt not in row["distinct_decisions"]:
                continue
        if start_date and row.get("interview_date") and row["interview_date"] < start_date:
            continue
        if end_date and row.get("interview_date") and row["interview_date"] > end_date:
            continue
        filtered.append(row)

    summary = {
        "total_rounds": len(enriched_rounds),
        "total_expected_feedback": sum(r["expected_count"] for r in enriched_rounds),
        "submitted_count": sum(r["submitted_count"] for r in enriched_rounds),
        "pending_count": sum(r["pending_count"] for r in enriched_rounds),
        "conflict_rounds": sum(1 for r in enriched_rounds if r["has_conflicting_decisions"]),
        "revision_requested_count": sum(r["revision_requested_count"] for r in enriched_rounds),
    }

    return {
        "rounds": filtered,
        "summary": summary,
        "job_titles": sorted(job_titles),
        "round_names": sorted(round_names),
        "interviewers": [
            {"user_id": k, "name": v}
            for k, v in sorted(interviewer_options.items(), key=lambda x: x[1].lower())
        ],
    }


def get_candidate_interview_evaluation_summary(
    candidate_id: int,
    *,
    actor_user_id: str,
    can_review_feedback: bool = False,
) -> Dict[str, Any]:
    """Candidate-level Interview Evaluation summary strictly distinct from Resume Screening."""
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    round_rows = conn.execute(
        f"""
        {_round_detail_select()}
         WHERE cir.candidate_id = ? AND c.user_id IS NOT NULL
         ORDER BY cir.sequence_order ASC, cir.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    if not round_rows:
        conn.close()
        return {
            "total_rounds": 0,
            "completed_rounds": 0,
            "pending_feedback_count": 0,
            "submitted_feedback_count": 0,
            "overall_progress_pct": 0,
            "has_conflicting_decisions": False,
            "rounds": [],
            "final_hiring_decision": {
                "status": "Pending Final Hiring Decision",
                "locked": False,
                "note": "Resume screening evaluation, interview round feedback, and final hiring decision are tracked separately.",
            },
        }

    round_ids = [int(r["id"]) for r in round_rows]
    inv_map = _fetch_round_interviewers_map(conn, round_ids)
    placeholders = ",".join("?" for _ in round_ids)
    fb_rows = conn.execute(
        f"SELECT * FROM interview_feedback WHERE interview_round_id IN ({placeholders}) ORDER BY id ASC",
        tuple(round_ids),
    ).fetchall()
    fb_ids = [int(f["id"]) for f in fb_rows]
    rev_map: Dict[int, List[Dict[str, Any]]] = {fid: [] for fid in fb_ids}
    if fb_ids:
        p2 = ",".join("?" for _ in fb_ids)
        revs = conn.execute(
            f"SELECT * FROM interview_feedback_revisions WHERE feedback_id IN ({p2}) ORDER BY id DESC",
            tuple(fb_ids),
        ).fetchall()
        for rv in revs:
            rev_map.setdefault(int(rv["feedback_id"]), []).append(_hydrate_revision_row(rv))
    conn.close()

    fb_by_round: Dict[int, List[Dict[str, Any]]] = {}
    for fr in fb_rows:
        if not can_review_feedback and fr["interviewer_user_id"] != uid:
            continue
        fb_by_round.setdefault(int(fr["interview_round_id"]), []).append(
            _hydrate_feedback_row(fr, rev_map.get(int(fr["id"]), []))
        )

    summary_rounds: List[Dict[str, Any]] = []
    completed_rounds = 0
    pending_feedback_count = 0
    submitted_feedback_count = 0
    any_conflict = False

    for r in round_rows:
        rid = int(r["id"])
        ivs = inv_map.get(rid, [])
        if r["status"] == "Completed":
            completed_rounds += 1
        item = _hydrate_round_instance_row(r, ivs)
        visible_fb = fb_by_round.get(rid, [])

        if can_review_feedback:
            expected_uids = {iv["interviewer_user_id"] for iv in ivs}
            sub_uids = {f["interviewer_user_id"] for f in visible_fb if f["status"] in ("Submitted", "Resubmitted")}
            submitted_feedback_count += len(sub_uids)
            pending_feedback_count += len(expected_uids - sub_uids)
        else:
            is_mine = any(iv["interviewer_user_id"] == uid for iv in ivs)
            if is_mine:
                has_sub = any(f["status"] in ("Submitted", "Resubmitted") for f in visible_fb)
                if has_sub:
                    submitted_feedback_count += 1
                elif r["status"] != "Cancelled":
                    pending_feedback_count += 1

        if item.get("has_conflicting_decisions"):
            any_conflict = True

        summary_rounds.append(
            {
                "id": rid,
                "sequence_order": item.get("sequence_order"),
                "round_name": item.get("round_name"),
                "interview_type": item.get("interview_type"),
                "status": item.get("status"),
                "interview_date": item.get("interview_date"),
                "hr_review_status": item.get("hr_review_status"),
                "has_conflicting_decisions": bool(item.get("has_conflicting_decisions")),
                "min_passing_score": item.get("min_passing_score"),
                "min_passing_criteria": item.get("min_passing_criteria"),
                "interviewers": ivs if can_review_feedback else [iv for iv in ivs if iv["interviewer_user_id"] == uid],
                "feedbacks": visible_fb,
            }
        )

    active_total = sum(1 for r in round_rows if r["status"] != "Cancelled")
    progress_pct = round((completed_rounds / active_total) * 100) if active_total else 0

    conn_fr = get_db_connection()
    fr_row = conn_fr.execute(
        """
        SELECT status, current_decision, approval_status, decision_by_name, decision_at, recommendation
          FROM final_reviews
         WHERE candidate_id = ?
         ORDER BY id DESC LIMIT 1
        """,
        (candidate_id,),
    ).fetchone()
    conn_fr.close()

    if fr_row:
        final_decision_summary = {
            "status": fr_row["status"],
            "decision": fr_row["current_decision"] or fr_row["recommendation"] or "",
            "approval_status": fr_row["approval_status"] or "Not Required",
            "decision_by_name": fr_row["decision_by_name"] or "",
            "decision_at": fr_row["decision_at"],
            "locked": fr_row["status"] in ("Selected", "Rejected"),
            "note": "Resume screening evaluation, interview round feedback, and final hiring decision are tracked separately.",
        }
    else:
        final_decision_summary = {
            "status": "Pending Final Hiring Decision",
            "locked": False,
            "note": "Resume screening evaluation, interview round feedback, and final hiring decision are tracked separately.",
        }

    return {
        "total_rounds": len(round_rows),
        "completed_rounds": completed_rounds,
        "pending_feedback_count": pending_feedback_count,
        "submitted_feedback_count": submitted_feedback_count,
        "overall_progress_pct": progress_pct,
        "has_conflicting_decisions": any_conflict,
        "rounds": summary_rounds,
        "final_hiring_decision": final_decision_summary,
    }


# ----------------------------------------------------------------------------
# Part 7 – Feedback & Approval Center, Rules, Multi-Stage Logic & Progression
# ----------------------------------------------------------------------------

APPROVAL_STATUSES = (
    "Pending Approval",
    "In Review",
    "Approved",
    "Rejected",
    "Changes Requested",
    "On Hold",
    "Not Required",
)

APPROVAL_MODES = ("sequential", "parallel")
APPROVAL_REQUIREMENTS = ("all", "quorum")


def _default_approval_rule(*, approval_required: bool = True) -> Dict[str, Any]:
    return {
        "approval_required": bool(approval_required),
        "approval_mode": "parallel",
        "approval_requirement": "all",
        "quorum_count": 1,
        "approver_roles": ["admin", "super_admin"] if approval_required else [],
        "approver_user_ids": [],
        "require_approval_comment": False,
        "require_rejection_reason": True,
        "allow_interviewer_self_approval": False,
    }


def _hydrate_approval_rule_row(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    return {
        "id": d.get("id"),
        "workflow_id": d.get("workflow_id"),
        "workflow_version_id": d.get("workflow_version_id"),
        "workflow_round_id": d.get("workflow_round_id"),
        "approval_required": bool(d.get("approval_required", 1)),
        "approval_mode": d.get("approval_mode") or "parallel",
        "approval_requirement": d.get("approval_requirement") or "all",
        "quorum_count": int(d.get("quorum_count") or 1),
        "approver_roles": _safe_json_loads(d.get("approver_roles_json"), []),
        "approver_user_ids": _safe_json_loads(d.get("approver_user_ids_json"), []),
        "require_approval_comment": bool(d.get("require_approval_comment", 0)),
        "require_rejection_reason": bool(d.get("require_rejection_reason", 1)),
        "allow_interviewer_self_approval": bool(d.get("allow_interviewer_self_approval", 0)),
    }


def _normalize_approval_rule_dict(
    raw: Any,
    *,
    approval_required: bool = True,
    round_name: str = "Round",
) -> Dict[str, Any]:
    base = _default_approval_rule(approval_required=approval_required)
    if not isinstance(raw, dict):
        return base

    req_flag = bool(raw.get("approval_required", approval_required))
    mode = str(raw.get("approval_mode") or "parallel").strip().lower()
    if mode not in APPROVAL_MODES:
        raise ValueError(f"Round '{round_name}': approval_mode must be 'sequential' or 'parallel'.")

    requirement = str(raw.get("approval_requirement") or "all").strip().lower()
    if requirement not in APPROVAL_REQUIREMENTS:
        raise ValueError(f"Round '{round_name}': approval_requirement must be 'all' or 'quorum'.")

    try:
        quorum = int(raw.get("quorum_count") or 1)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Round '{round_name}': quorum_count must be an integer.") from exc
    if quorum < 1:
        raise ValueError(f"Round '{round_name}': quorum_count must be at least 1.")

    roles_raw = raw.get("approver_roles") if isinstance(raw.get("approver_roles"), list) else []
    cleaned_roles = []
    for r in roles_raw:
        s = str(r or "").strip().lower()
        if s in VALID_ROLES and s not in cleaned_roles:
            cleaned_roles.append(s)

    users_raw = raw.get("approver_user_ids") if isinstance(raw.get("approver_user_ids"), list) else []
    cleaned_users = []
    for u in users_raw:
        s = str(u or "").strip()
        if s and s not in cleaned_users:
            cleaned_users.append(s)

    if req_flag and not cleaned_roles and not cleaned_users:
        cleaned_roles = ["admin", "super_admin"]

    return {
        "approval_required": req_flag,
        "approval_mode": mode,
        "approval_requirement": requirement,
        "quorum_count": quorum,
        "approver_roles": cleaned_roles,
        "approver_user_ids": cleaned_users,
        "require_approval_comment": bool(raw.get("require_approval_comment", False)),
        "require_rejection_reason": bool(raw.get("require_rejection_reason", True)),
        "allow_interviewer_self_approval": bool(raw.get("allow_interviewer_self_approval", False)),
    }


def _fetch_round_approval_rule_tx(
    cur: sqlite3.Cursor,
    *,
    workflow_round_id: Optional[int],
    approval_required_flag: bool,
) -> Dict[str, Any]:
    if workflow_round_id:
        row = cur.execute(
            "SELECT * FROM approval_rules WHERE workflow_round_id = ?",
            (workflow_round_id,),
        ).fetchone()
        if row:
            return _hydrate_approval_rule_row(row)
    return _default_approval_rule(approval_required=approval_required_flag)


def _resolve_rule_approvers_tx(
    cur: sqlite3.Cursor,
    *,
    rule: Dict[str, Any],
    interviewer_user_id: str,
) -> List[Dict[str, str]]:
    """Resolve ordered approver list from explicit approver_user_ids + approver_roles."""
    allow_self = bool(rule.get("allow_interviewer_self_approval", False))
    explicit_ids = list(rule.get("approver_user_ids") or [])
    roles = list(rule.get("approver_roles") or [])

    resolved: List[Dict[str, str]] = []
    seen = set()

    def _add_row(u_row: sqlite3.Row) -> None:
        suid = str(u_row["supabase_user_id"] or "").strip()
        if not suid or suid in seen:
            return
        if not allow_self and suid == interviewer_user_id:
            return
        seen.add(suid)
        resolved.append(
            {
                "user_id": suid,
                "full_name": u_row["full_name"] or u_row["email"] or suid,
                "email": u_row["email"] or "",
                "role": u_row["role"] or "",
            }
        )

    for uid in explicit_ids:
        u_row = cur.execute(
            "SELECT * FROM app_users WHERE supabase_user_id = ? AND is_active = 1",
            (uid,),
        ).fetchone()
        if u_row:
            _add_row(u_row)

    # Role-based approvers apply when no explicit user list was pinned (or supplemented cleanly if roles selected alongside)
    if roles and not explicit_ids:
        placeholders = ",".join("?" for _ in roles)
        role_rows = cur.execute(
            f"""
            SELECT * FROM app_users
             WHERE is_active = 1
               AND role IN ({placeholders})
               AND supabase_user_id IS NOT NULL
               AND TRIM(supabase_user_id) != ''
             ORDER BY CASE role WHEN 'approver' THEN 1 WHEN 'admin' THEN 2 WHEN 'super_admin' THEN 3 ELSE 4 END, id ASC
            """,
            tuple(roles),
        ).fetchall()
        for rr in role_rows:
            _add_row(rr)

    # Fallback: if allow_self=False filtered out everyone, allow active approver/admin/super_admin excluding author
    if not resolved:
        fallback_rows = cur.execute(
            """
            SELECT * FROM app_users
             WHERE is_active = 1
               AND role IN ('approver', 'admin', 'super_admin')
               AND supabase_user_id IS NOT NULL
               AND TRIM(supabase_user_id) != ''
             ORDER BY CASE role WHEN 'approver' THEN 1 WHEN 'admin' THEN 2 WHEN 'super_admin' THEN 3 ELSE 4 END, id ASC
            """
        ).fetchall()
        for fr in fallback_rows:
            _add_row(fr)

    return resolved


def _log_approval_history_tx(
    cur: sqlite3.Cursor,
    *,
    candidate_id: int,
    job_id: Optional[int],
    process_id: int,
    interview_round_id: int,
    round_name: str,
    feedback_id: int,
    approver_user_id: str,
    approver_name: str,
    previous_status: str,
    new_status: str,
    action: str,
    comment: str = "",
    reason: str = "",
    details: str = "",
) -> None:
    cur.execute(
        """
        INSERT INTO approval_history (
            candidate_id, job_id, process_id, interview_round_id, round_name,
            feedback_id, approver_user_id, approver_name,
            previous_status, new_status, action, comment, reason, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            candidate_id,
            job_id,
            process_id,
            interview_round_id,
            round_name or "",
            feedback_id,
            approver_user_id,
            approver_name or approver_user_id,
            previous_status or "",
            new_status,
            action,
            comment or "",
            reason or "",
            details or "",
        ),
    )
    _safe_log_audit_tx(
        cur,
        action=f"approval_{action}",
        category="Interview Workflow",
        entity_type="approval",
        entity_id=feedback_id,
        actor_user_id=approver_user_id,
        actor_name=approver_name or approver_user_id,
        candidate_id=candidate_id,
        previous_value=previous_status,
        new_value=new_status,
        reason=comment or reason or details or "",
        source="User",
    )


def _compute_approval_progress(
    assignments: List[Dict[str, Any]],
    rule: Dict[str, Any],
    approval_status: str,
) -> Dict[str, Any]:
    total = len(assignments)
    completed = sum(1 for a in assignments if a.get("assignment_status") == "Approved")
    requirement = rule.get("approval_requirement") or "all"
    quorum = int(rule.get("quorum_count") or 1)
    required_count = total if requirement == "all" else min(max(1, quorum), max(1, total))
    pending_names = [
        a["approver_name"] or a["approver_email"]
        for a in assignments
        if a.get("assignment_status") == "Pending"
    ]
    waiting_names = [
        a["approver_name"] or a["approver_email"]
        for a in assignments
        if a.get("assignment_status") == "Waiting"
    ]

    if approval_status == "Not Required":
        label = "Approval not required for this round"
    elif approval_status == "Approved":
        label = f"All required approvals completed ({completed} of {required_count})"
    elif approval_status == "Rejected":
        label = "Approval rejected — sent to HR for review"
    elif approval_status == "Changes Requested":
        label = "Changes requested — awaiting interviewer revision"
    elif approval_status == "On Hold":
        label = "Approval paused on hold"
    elif total == 0:
        label = "Awaiting approver assignment"
    elif pending_names:
        label = f"{completed} of {required_count} approvals completed · Waiting for {pending_names[0]}"
    else:
        label = f"{completed} of {required_count} approvals completed"

    return {
        "completed_count": completed,
        "required_count": required_count if approval_status != "Not Required" else 0,
        "total_assigned": total,
        "approval_mode": rule.get("approval_mode") or "parallel",
        "approval_requirement": requirement,
        "pending_approvers": pending_names,
        "waiting_approvers": waiting_names,
        "progress_label": label,
    }


def _apply_progression_after_approval_tx(
    cur: sqlite3.Cursor,
    *,
    round_row: sqlite3.Row,
    feedback_id: int,
    feedback_decision: str,
    actor_user_id: str,
    actor_name: str,
) -> Tuple[str, str]:
    """Compute progression_status & notify HR cleanly when required approvals are completed."""
    rid = int(round_row["id"])
    cid = int(round_row["candidate_id"])
    pid = int(round_row["process_id"])
    cand_name = round_row["candidate_name"] if "candidate_name" in round_row.keys() else "Candidate"
    rname = round_row["round_name"]
    has_conflict = bool(round_row["has_conflicting_decisions"])

    # Check if a subsequent round exists in this process
    next_round = cur.execute(
        """
        SELECT id, round_name FROM candidate_interview_rounds
         WHERE process_id = ? AND sequence_order > ? AND status != 'Cancelled'
         ORDER BY sequence_order ASC LIMIT 1
        """,
        (pid, round_row["sequence_order"]),
    ).fetchone()

    if has_conflict or feedback_decision == "Needs Further Review":
        prog_status = "HR Review Required"
        _create_notifications_tx(
            cur,
            event_type="hr_action_required",
            title=f"HR Action Required: {cand_name}",
            message=f"{rname} completed approvals ({feedback_decision or 'Conflict Flagged'}) and requires HR review before progression.",
            candidate_id=cid,
            interview_round_id=rid,
            interviewer_user_ids=[],
            actor_user_id=actor_user_id,
            include_hr=True,
            include_actor=False,
            deduplicate_unread=True,
        )
    elif feedback_decision == "Pass":
        prog_status = "Ready for Next Round" if next_round else "Process Complete"
        _create_notifications_tx(
            cur,
            event_type="candidate_ready_for_next_round" if next_round else "all_approvals_completed",
            title=f"{'Ready for Next Round' if next_round else 'Round Approved'}: {cand_name}",
            message=(
                f"{rname} is approved (Pass). {cand_name} can now be assigned/scheduled for {next_round['round_name']}."
                if next_round
                else f"Final workflow round '{rname}' approved (Pass) for {cand_name}."
            ),
            candidate_id=cid,
            interview_round_id=rid,
            interviewer_user_ids=[],
            actor_user_id=actor_user_id,
            include_hr=True,
            include_actor=False,
        )
    elif feedback_decision == "Fail":
        # Do not auto-reject/close candidate record or send emails
        prog_status = "HR Review Required"
        _create_notifications_tx(
            cur,
            event_type="hr_action_required",
            title=f"Approved Fail — HR Review: {cand_name}",
            message=f"{rname} evaluation (Fail) was approved by {actor_name}. HR review is required.",
            candidate_id=cid,
            interview_round_id=rid,
            interviewer_user_ids=[],
            actor_user_id=actor_user_id,
            include_hr=True,
            include_actor=False,
        )
    else:
        # Hold or unspecified decision pauses progression until HR reviews
        prog_status = "Paused"
        _create_notifications_tx(
            cur,
            event_type="hr_action_required",
            title=f"Interview On Hold — HR Review: {cand_name}",
            message=f"{rname} evaluation ({feedback_decision or 'Hold'}) is approved as paused pending HR review.",
            candidate_id=cid,
            interview_round_id=rid,
            interviewer_user_ids=[],
            actor_user_id=actor_user_id,
            include_hr=True,
            include_actor=False,
        )

    cur.execute(
        """
        UPDATE candidate_interview_rounds
           SET approval_status = 'Approved',
               progression_status = ?,
               approved_at = CURRENT_TIMESTAMP,
               approved_by = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (prog_status, actor_user_id, rid),
    )
    _maybe_notify_ready_for_final_review_tx(
        cur,
        candidate_id=cid,
        job_id=round_row["job_id"],
        process_id=int(round_row["process_id"]),
        round_instance_id=rid,
        actor_user_id=actor_user_id,
    )
    return prog_status, (next_round["round_name"] if next_round else "")


def _initiate_feedback_approval_tx(
    cur: sqlite3.Cursor,
    *,
    round_instance_id: int,
    feedback_id: int,
    round_row: sqlite3.Row,
    interviewer_user_id: str,
    interviewer_name: str,
) -> None:
    """Create or refresh approval workflow state when feedback is submitted/resubmitted."""
    wr_id = round_row["workflow_round_id"]
    req_flag = bool(round_row["approval_required"] if "approval_required" in round_row.keys() else 1)
    rule = _fetch_round_approval_rule_tx(
        cur,
        workflow_round_id=wr_id,
        approval_required_flag=req_flag,
    )

    fb_row = cur.execute("SELECT * FROM interview_feedback WHERE id = ?", (feedback_id,)).fetchone()
    if not fb_row:
        return

    cand_name = round_row["candidate_name"] if "candidate_name" in round_row.keys() else "Candidate"
    rname = round_row["round_name"]

    if not rule.get("approval_required", req_flag):
        # Round requires no approval: mark Not Required & apply progression immediately cleanly
        cur.execute(
            "UPDATE interview_feedback SET approval_status = 'Not Required', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (feedback_id,),
        )
        prog_status, _ = _apply_progression_after_approval_tx(
            cur,
            round_row=round_row,
            feedback_id=feedback_id,
            feedback_decision=fb_row["decision"] or "",
            actor_user_id=interviewer_user_id,
            actor_name=interviewer_name,
        )
        cur.execute(
            "UPDATE candidate_interview_rounds SET approval_status = 'Not Required' WHERE id = ?",
            (round_instance_id,),
        )
        _log_approval_history_tx(
            cur,
            candidate_id=int(round_row["candidate_id"]),
            job_id=round_row["job_id"],
            process_id=int(round_row["process_id"]),
            interview_round_id=round_instance_id,
            round_name=rname,
            feedback_id=feedback_id,
            approver_user_id=interviewer_user_id,
            approver_name=interviewer_name,
            previous_status="Not Required",
            new_status="Not Required",
            action="approval_not_required",
            details=f"Approval not required per workflow config. Progression status: {prog_status}.",
        )
        return

    # Approval required: resolve approvers and seed assignments for current revision cycle
    cycle = int(fb_row["approval_revision_cycle"] or 0)
    if fb_row["status"] == "Resubmitted":
        cycle += 1

    # Preserve existing custom assignments if HR already assigned specific approvers on this feedback_id
    existing_assigns = cur.execute(
        "SELECT * FROM approval_assignments WHERE feedback_id = ? ORDER BY sequence_order ASC, id ASC",
        (feedback_id,),
    ).fetchall()

    mode = rule.get("approval_mode") or "parallel"
    if existing_assigns:
        for idx, ea in enumerate(existing_assigns, start=1):
            st = "Pending" if (mode == "parallel" or idx == 1) else "Waiting"
            cur.execute(
                "UPDATE approval_assignments SET assignment_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (st, ea["id"]),
            )
        active_uids = [
            ea["approver_user_id"]
            for idx, ea in enumerate(existing_assigns, start=1)
            if mode == "parallel" or idx == 1
        ]
    else:
        approvers = _resolve_rule_approvers_tx(
            cur,
            rule=rule,
            interviewer_user_id=interviewer_user_id,
        )
        for idx, ap in enumerate(approvers, start=1):
            st = "Pending" if (mode == "parallel" or idx == 1) else "Waiting"
            cur.execute(
                """
                INSERT INTO approval_assignments (
                    interview_round_id, process_id, candidate_id, feedback_id,
                    approver_user_id, approver_name, approver_email, approver_role,
                    sequence_order, assignment_status, assigned_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    round_instance_id,
                    round_row["process_id"],
                    round_row["candidate_id"],
                    feedback_id,
                    ap["user_id"],
                    ap["full_name"],
                    ap["email"],
                    ap["role"],
                    idx,
                    st,
                    interviewer_user_id,
                ),
            )
        active_uids = [
            ap["user_id"]
            for idx, ap in enumerate(approvers, start=1)
            if mode == "parallel" or idx == 1
        ]

    cur.execute(
        """
        UPDATE interview_feedback
           SET approval_status = 'Pending Approval',
               approval_revision_cycle = ?,
               hold_reason = '',
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (cycle, feedback_id),
    )
    cur.execute(
        """
        UPDATE candidate_interview_rounds
           SET approval_status = 'Pending Approval',
               progression_status = 'Locked',
               approval_revision_cycle = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (cycle, round_instance_id),
    )
    _log_approval_history_tx(
        cur,
        candidate_id=int(round_row["candidate_id"]),
        job_id=round_row["job_id"],
        process_id=int(round_row["process_id"]),
        interview_round_id=round_instance_id,
        round_name=rname,
        feedback_id=feedback_id,
        approver_user_id=interviewer_user_id,
        approver_name=interviewer_name,
        previous_status=fb_row["approval_status"] or "",
        new_status="Pending Approval",
        action="approval_initiated",
        details=f"Feedback routed to approval ({mode}, {len(active_uids)} actionable approver(s)).",
    )
    if active_uids:
        _create_notifications_tx(
            cur,
            event_type="approval_assigned",
            title=f"Approval Assigned: {cand_name}",
            message=f"{rname} feedback from {interviewer_name} is ready for your approval.",
            candidate_id=int(round_row["candidate_id"]),
            interview_round_id=round_instance_id,
            interviewer_user_ids=active_uids,
            actor_user_id=interviewer_user_id,
            include_hr=False,
            include_actor=False,
        )
        _create_notifications_tx(
            cur,
            event_type="approval_pending",
            title=f"Approval Pending: {cand_name}",
            message=f"Pending approval action on {rname} for {cand_name}.",
            candidate_id=int(round_row["candidate_id"]),
            interview_round_id=round_instance_id,
            interviewer_user_ids=active_uids,
            actor_user_id=interviewer_user_id,
            include_hr=False,
            include_actor=False,
            deduplicate_unread=True,
        )


def list_assignable_approvers() -> List[Dict[str, Any]]:
    """Return active users eligible to serve as designated approvers."""
    conn = get_db_connection()
    rows = conn.execute(
        """
        SELECT id, supabase_user_id, full_name, email, role, permissions_json
          FROM app_users
         WHERE is_active = 1
           AND supabase_user_id IS NOT NULL
           AND TRIM(supabase_user_id) != ''
         ORDER BY CASE role WHEN 'approver' THEN 1 WHEN 'super_admin' THEN 2 WHEN 'admin' THEN 3 ELSE 4 END, full_name ASC
        """
    ).fetchall()
    conn.close()
    items = []
    for r in rows:
        eff = resolve_permissions(r["role"], parse_custom_permissions(r["permissions_json"]))
        items.append(
            {
                "id": r["id"],
                "user_id": r["supabase_user_id"],
                "full_name": r["full_name"] or r["email"],
                "email": r["email"],
                "role": r["role"],
                "has_approve_permission": "approve_candidates" in eff,
            }
        )
    return items


def configure_workflow_round_approval_rule(
    workflow_round_id: int,
    *,
    payload: Dict[str, Any],
    actor_user_id: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        wr = cur.execute("SELECT * FROM workflow_rounds WHERE id = ?", (workflow_round_id,)).fetchone()
        if not wr:
            conn.rollback()
            return None
        norm = _normalize_approval_rule_dict(
            payload,
            approval_required=bool(payload.get("approval_required", True)),
            round_name=wr["round_name"],
        )
        cur.execute(
            "UPDATE workflow_rounds SET approval_required = ? WHERE id = ?",
            (1 if norm["approval_required"] else 0, workflow_round_id),
        )
        cur.execute(
            """
            INSERT INTO approval_rules (
                workflow_id, workflow_version_id, workflow_round_id,
                approval_required, approval_mode, approval_requirement, quorum_count,
                approver_roles_json, approver_user_ids_json,
                require_approval_comment, require_rejection_reason,
                allow_interviewer_self_approval, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(workflow_round_id) DO UPDATE SET
                approval_required = excluded.approval_required,
                approval_mode = excluded.approval_mode,
                approval_requirement = excluded.approval_requirement,
                quorum_count = excluded.quorum_count,
                approver_roles_json = excluded.approver_roles_json,
                approver_user_ids_json = excluded.approver_user_ids_json,
                require_approval_comment = excluded.require_approval_comment,
                require_rejection_reason = excluded.require_rejection_reason,
                allow_interviewer_self_approval = excluded.allow_interviewer_self_approval,
                updated_at = CURRENT_TIMESTAMP
            """,
            (
                wr["workflow_id"],
                wr["workflow_version_id"],
                workflow_round_id,
                1 if norm["approval_required"] else 0,
                norm["approval_mode"],
                norm["approval_requirement"],
                int(norm["quorum_count"]),
                json.dumps(norm["approver_roles"]),
                json.dumps(norm["approver_user_ids"]),
                1 if norm["require_approval_comment"] else 0,
                1 if norm["require_rejection_reason"] else 0,
                1 if norm["allow_interviewer_self_approval"] else 0,
                uid,
            ),
        )
        row = cur.execute(
            "SELECT * FROM approval_rules WHERE workflow_round_id = ?",
            (workflow_round_id,),
        ).fetchone()
        conn.commit()
        return _hydrate_approval_rule_row(row)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def assign_feedback_approvers(
    feedback_id: int,
    *,
    approver_user_ids: List[str],
    approval_mode: Optional[str] = None,
    approval_requirement: Optional[str] = None,
    quorum_count: Optional[int] = None,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_ids: List[str] = []
    for ap in approver_user_ids or []:
        s = str(ap or "").strip()
        if s and s not in cleaned_ids:
            cleaned_ids.append(s)
    if not cleaned_ids:
        raise ValueError("Select at least one active approver.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        fb = cur.execute(
            """
            SELECT f.*, cir.workflow_id, cir.workflow_version_id, cir.workflow_round_id,
                   cir.round_name, cir.approval_status AS round_approval_status,
                   c.name AS candidate_name
              FROM interview_feedback f
              JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
              JOIN candidates c ON c.id = f.candidate_id
             WHERE f.id = ? AND c.user_id IS NOT NULL
            """,
            (feedback_id,),
        ).fetchone()
        if not fb:
            conn.rollback()
            return None

        wr_id = fb["workflow_round_id"]
        rule = _fetch_round_approval_rule_tx(cur, workflow_round_id=wr_id, approval_required_flag=True)
        resolved_mode = (approval_mode or rule["approval_mode"]).strip().lower()
        if resolved_mode not in APPROVAL_MODES:
            raise ValueError("approval_mode must be 'sequential' or 'parallel'.")
        resolved_req = (approval_requirement or rule["approval_requirement"]).strip().lower()
        if resolved_req not in APPROVAL_REQUIREMENTS:
            raise ValueError("approval_requirement must be 'all' or 'quorum'.")
        resolved_quorum = int(quorum_count if quorum_count is not None else rule["quorum_count"])
        if resolved_quorum < 1:
            raise ValueError("quorum_count must be at least 1.")

        if wr_id:
            cur.execute(
                """
                INSERT INTO approval_rules (
                    workflow_id, workflow_version_id, workflow_round_id,
                    approval_required, approval_mode, approval_requirement, quorum_count,
                    approver_roles_json, approver_user_ids_json, created_by
                ) VALUES (?, ?, ?, 1, ?, ?, ?, '[]', ?, ?)
                ON CONFLICT(workflow_round_id) DO UPDATE SET
                    approval_required = 1,
                    approval_mode = excluded.approval_mode,
                    approval_requirement = excluded.approval_requirement,
                    quorum_count = excluded.quorum_count,
                    approver_user_ids_json = excluded.approver_user_ids_json,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (
                    fb["workflow_id"],
                    fb["workflow_version_id"],
                    wr_id,
                    resolved_mode,
                    resolved_req,
                    resolved_quorum,
                    json.dumps(cleaned_ids),
                    uid,
                ),
            )

        # Resolve active user records preserving order
        approvers: List[Dict[str, str]] = []
        for ap_uid in cleaned_ids:
            u_row = cur.execute(
                "SELECT * FROM app_users WHERE supabase_user_id = ? AND is_active = 1",
                (ap_uid,),
            ).fetchone()
            if not u_row:
                raise ValueError(f"Approver user '{ap_uid}' is invalid or inactive.")
            if not rule.get("allow_interviewer_self_approval", False) and ap_uid == fb["interviewer_user_id"]:
                raise ValueError("An interviewer cannot be assigned to approve their own feedback.")
            approvers.append(
                {
                    "user_id": ap_uid,
                    "full_name": u_row["full_name"] or u_row["email"],
                    "email": u_row["email"] or "",
                    "role": u_row["role"] or "",
                }
            )

        cur.execute("DELETE FROM approval_assignments WHERE feedback_id = ?", (feedback_id,))
        active_uids: List[str] = []
        for idx, ap in enumerate(approvers, start=1):
            st = "Pending" if (resolved_mode == "parallel" or idx == 1) else "Waiting"
            if st == "Pending":
                active_uids.append(ap["user_id"])
            cur.execute(
                """
                INSERT INTO approval_assignments (
                    interview_round_id, process_id, candidate_id, feedback_id,
                    approver_user_id, approver_name, approver_email, approver_role,
                    sequence_order, assignment_status, assigned_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    fb["interview_round_id"],
                    fb["process_id"],
                    fb["candidate_id"],
                    feedback_id,
                    ap["user_id"],
                    ap["full_name"],
                    ap["email"],
                    ap["role"],
                    idx,
                    st,
                    uid,
                ),
            )

        if fb["approval_status"] in ("Not Required", "Pending Approval", "In Review"):
            cur.execute(
                "UPDATE interview_feedback SET approval_status = 'Pending Approval', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (feedback_id,),
            )
            cur.execute(
                "UPDATE candidate_interview_rounds SET approval_status = 'Pending Approval', progression_status = 'Locked' WHERE id = ?",
                (fb["interview_round_id"],),
            )

        _log_approval_history_tx(
            cur,
            candidate_id=int(fb["candidate_id"]),
            job_id=fb["job_id"],
            process_id=int(fb["process_id"]),
            interview_round_id=int(fb["interview_round_id"]),
            round_name=fb["round_name"],
            feedback_id=feedback_id,
            approver_user_id=uid,
            approver_name=actor_name or uid,
            previous_status=fb["approval_status"] or "",
            new_status="Pending Approval",
            action="approvers_assigned",
            details=f"Assigned {len(approvers)} approver(s) ({resolved_mode}, {resolved_req}).",
        )

        if active_uids:
            _create_notifications_tx(
                cur,
                event_type="approval_assigned",
                title=f"Approval Assigned: {fb['candidate_name']}",
                message=f"You were assigned to approve {fb['round_name']} feedback for {fb['candidate_name']}.",
                candidate_id=int(fb["candidate_id"]),
                interview_round_id=int(fb["interview_round_id"]),
                interviewer_user_ids=active_uids,
                actor_user_id=uid,
                include_hr=False,
                include_actor=False,
            )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_approval_feedback_detail(
        feedback_id,
        actor_user_id=uid,
        can_review_feedback=True,
        has_approve_permission=True,
    )


def process_approval_action(
    feedback_id: int,
    *,
    action: str,
    comment: str = "",
    reason: str = "",
    actor_user_id: str,
    actor_name: str,
    can_manage_approvals: bool = False,
    has_approve_permission: bool = False,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    action_clean = (action or "").strip().lower()
    if action_clean not in ("approve", "reject", "request_changes", "hold"):
        raise ValueError("Invalid approval action. Must be approve, reject, request_changes, or hold.")

    cleaned_comment = (comment or "").strip()
    cleaned_reason = (reason or "").strip()

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        fb = cur.execute(
            """
            SELECT f.*, cir.workflow_round_id, cir.sequence_order AS round_sequence,
                   cir.round_name, cir.process_id AS round_process_id,
                   cir.has_conflicting_decisions, COALESCE(wr.approval_required, 1) AS cir_approval_req,
                   c.name AS candidate_name
              FROM interview_feedback f
              JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
              LEFT JOIN workflow_rounds wr ON wr.id = cir.workflow_round_id
              JOIN candidates c ON c.id = f.candidate_id
             WHERE f.id = ? AND c.user_id IS NOT NULL
            """,
            (feedback_id,),
        ).fetchone()
        if not fb:
            conn.rollback()
            return None

        if fb["status"] not in ("Submitted", "Resubmitted"):
            raise ValueError("Only submitted feedback can undergo approval actions.")

        rule = _fetch_round_approval_rule_tx(
            cur,
            workflow_round_id=fb["workflow_round_id"],
            approval_required_flag=True,
        )
        if not rule.get("allow_interviewer_self_approval", False) and fb["interviewer_user_id"] == uid:
            raise PermissionError("Interviewers cannot approve or reject their own submitted feedback.")

        assign_rows = cur.execute(
            "SELECT * FROM approval_assignments WHERE feedback_id = ? ORDER BY sequence_order ASC, id ASC",
            (feedback_id,),
        ).fetchall()
        my_assign = next((a for a in assign_rows if a["approver_user_id"] == uid), None)

        if not my_assign:
            if not (can_manage_approvals and has_approve_permission):
                raise PermissionError("Access denied: you are not an assigned approver for this evaluation.")

        current_approval_status = fb["approval_status"] or "Pending Approval"
        if current_approval_status == "On Hold":
            raise FileExistsError("This approval is paused On Hold. An HR user must resume it first.")
        if current_approval_status == "Rejected":
            raise FileExistsError("This approval was Rejected. HR review or resume is required.")
        if current_approval_status == "Changes Requested":
            raise FileExistsError("Changes have been requested. Waiting for interviewer resubmission.")
        if current_approval_status == "Approved":
            raise FileExistsError("All required approvals for this feedback are already completed.")
        if current_approval_status == "Not Required":
            raise ValueError("Approval is not required for this interview round.")

        if my_assign:
            if my_assign["assignment_status"] == "Waiting":
                raise FileExistsError("Sequential approval order: previous approver(s) must complete approval first.")
            if my_assign["assignment_status"] == "Approved":
                raise FileExistsError("Duplicate approval prevented: you have already approved this feedback cycle.")

        cycle = int(fb["approval_revision_cycle"] or 0)
        dup_rec = cur.execute(
            """
            SELECT id FROM approval_records
             WHERE feedback_id = ? AND approver_user_id = ? AND revision_cycle = ?
            """,
            (feedback_id, uid, cycle),
        ).fetchone()
        if dup_rec:
            raise FileExistsError("Duplicate approval submission is not allowed for this revision cycle.")

        effective_reason = cleaned_reason or cleaned_comment
        if action_clean == "approve" and rule.get("require_approval_comment") and not (cleaned_comment or cleaned_reason):
            raise ValueError("An approval comment is required by the workflow's approval rule.")
        if action_clean == "reject" and not effective_reason:
            raise ValueError("A mandatory comment or reason is required to reject an evaluation.")
        if action_clean in ("request_changes", "hold") and not effective_reason:
            raise ValueError(f"A mandatory comment or reason is required to {action_clean.replace('_', ' ')}.")
        cleaned_reason = effective_reason

        status_for_action = {
            "approve": "Approved",
            "reject": "Rejected",
            "request_changes": "Changes Requested",
            "hold": "On Hold",
        }[action_clean]

        cur.execute(
            """
            INSERT INTO approval_records (
                feedback_id, interview_round_id, process_id, candidate_id,
                approver_user_id, approver_name, revision_cycle, action,
                decision_status, comment, reason
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                feedback_id,
                fb["interview_round_id"],
                fb["process_id"],
                fb["candidate_id"],
                uid,
                actor_name or uid,
                cycle,
                action_clean,
                status_for_action,
                cleaned_comment,
                cleaned_reason,
            ),
        )

        if my_assign:
            cur.execute(
                "UPDATE approval_assignments SET assignment_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (status_for_action, my_assign["id"]),
            )
        else:
            # Record HR/Admin acting assignment cleanly
            cur.execute(
                """
                INSERT INTO approval_assignments (
                    interview_round_id, process_id, candidate_id, feedback_id,
                    approver_user_id, approver_name, approver_email, approver_role,
                    sequence_order, assignment_status, assigned_by
                ) VALUES (?, ?, ?, ?, ?, ?, '', 'admin', ?, ?, ?)
                """,
                (
                    fb["interview_round_id"],
                    fb["process_id"],
                    fb["candidate_id"],
                    feedback_id,
                    uid,
                    actor_name or uid,
                    len(assign_rows) + 1,
                    status_for_action,
                    uid,
                ),
            )

        cand_name = fb["candidate_name"] or "Candidate"
        rname = fb["round_name"]
        rid = int(fb["interview_round_id"])
        cid = int(fb["candidate_id"])

        if action_clean == "approve":
            # Re-fetch assignments after update to compute completion
            updated_assigns = cur.execute(
                "SELECT * FROM approval_assignments WHERE feedback_id = ? ORDER BY sequence_order ASC, id ASC",
                (feedback_id,),
            ).fetchall()
            approved_count = sum(1 for a in updated_assigns if a["assignment_status"] == "Approved")
            total_count = len(updated_assigns)
            req_type = rule.get("approval_requirement") or "all"
            quorum_target = total_count if req_type == "all" else min(int(rule.get("quorum_count") or 1), max(1, total_count))
            all_done = approved_count >= quorum_target

            if all_done:
                # Mark remaining waiting/pending rows Skipped cleanly once quorum/all met
                cur.execute(
                    """
                    UPDATE approval_assignments
                       SET assignment_status = 'Skipped', updated_at = CURRENT_TIMESTAMP
                     WHERE feedback_id = ? AND assignment_status IN ('Waiting', 'Pending')
                    """,
                    (feedback_id,),
                )
                cur.execute(
                    """
                    UPDATE interview_feedback
                       SET approval_status = 'Approved',
                           approved_at = CURRENT_TIMESTAMP,
                           updated_at = CURRENT_TIMESTAMP
                     WHERE id = ?
                    """,
                    (feedback_id,),
                )
                _log_approval_history_tx(
                    cur,
                    candidate_id=cid,
                    job_id=fb["job_id"],
                    process_id=int(fb["process_id"]),
                    interview_round_id=rid,
                    round_name=rname,
                    feedback_id=feedback_id,
                    approver_user_id=uid,
                    approver_name=actor_name or uid,
                    previous_status=current_approval_status,
                    new_status="Approved",
                    action="approved",
                    comment=cleaned_comment,
                    details=f"Approval completed ({approved_count} of {quorum_target} required).",
                )
                round_full = cur.execute(
                    """
                    SELECT cir.*, wr.approval_required, c.name AS candidate_name
                      FROM candidate_interview_rounds cir
                      JOIN candidates c ON c.id = cir.candidate_id
                      LEFT JOIN workflow_rounds wr ON wr.id = cir.workflow_round_id
                     WHERE cir.id = ?
                    """,
                    (rid,),
                ).fetchone()
                _apply_progression_after_approval_tx(
                    cur,
                    round_row=round_full,
                    feedback_id=feedback_id,
                    feedback_decision=fb["decision"] or "",
                    actor_user_id=uid,
                    actor_name=actor_name or uid,
                )
                _create_notifications_tx(
                    cur,
                    event_type="approval_completed",
                    title=f"All Approvals Completed: {cand_name}",
                    message=f"{rname} evaluation approved by {actor_name}. All required approvals ({approved_count}/{quorum_target}) are complete.",
                    candidate_id=cid,
                    interview_round_id=rid,
                    interviewer_user_ids=[fb["interviewer_user_id"]],
                    actor_user_id=uid,
                    include_hr=True,
                    include_actor=False,
                )
            else:
                # Partial approval: stay 'In Review', and if sequential, unlock the next Waiting approver
                if (rule.get("approval_mode") or "parallel") == "sequential":
                    next_waiting = next((a for a in updated_assigns if a["assignment_status"] == "Waiting"), None)
                    if next_waiting:
                        cur.execute(
                            "UPDATE approval_assignments SET assignment_status = 'Pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            (next_waiting["id"],),
                        )
                        _create_notifications_tx(
                            cur,
                            event_type="approval_assigned",
                            title=f"Your Turn to Approve: {cand_name}",
                            message=f"{actor_name} approved step {approved_count}. {rname} evaluation is now awaiting your approval.",
                            candidate_id=cid,
                            interview_round_id=rid,
                            interviewer_user_ids=[next_waiting["approver_user_id"]],
                            actor_user_id=uid,
                            include_hr=False,
                            include_actor=False,
                        )
                        _create_notifications_tx(
                            cur,
                            event_type="approval_pending",
                            title=f"Approval Pending: {cand_name}",
                            message=f"Sequential approval awaiting {next_waiting['approver_name']} on {rname}.",
                            candidate_id=cid,
                            interview_round_id=rid,
                            interviewer_user_ids=[next_waiting["approver_user_id"]],
                            actor_user_id=uid,
                            include_hr=False,
                            include_actor=False,
                            deduplicate_unread=True,
                        )

                cur.execute(
                    "UPDATE interview_feedback SET approval_status = 'In Review', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (feedback_id,),
                )
                cur.execute(
                    "UPDATE candidate_interview_rounds SET approval_status = 'In Review', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (rid,),
                )
                _log_approval_history_tx(
                    cur,
                    candidate_id=cid,
                    job_id=fb["job_id"],
                    process_id=int(fb["process_id"]),
                    interview_round_id=rid,
                    round_name=rname,
                    feedback_id=feedback_id,
                    approver_user_id=uid,
                    approver_name=actor_name or uid,
                    previous_status=current_approval_status,
                    new_status="In Review",
                    action="approved",
                    comment=cleaned_comment,
                    details=f"Approved step ({approved_count} of {quorum_target} required completed).",
                )
                _create_notifications_tx(
                    cur,
                    event_type="approval_completed",
                    title=f"Approval Step Completed: {cand_name}",
                    message=f"{actor_name} approved {rname} ({approved_count} of {quorum_target} required).",
                    candidate_id=cid,
                    interview_round_id=rid,
                    interviewer_user_ids=[],
                    actor_user_id=uid,
                    include_hr=True,
                    include_actor=False,
                )

        elif action_clean == "reject":
            cur.execute(
                "UPDATE interview_feedback SET approval_status = 'Rejected', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (feedback_id,),
            )
            cur.execute(
                """
                UPDATE candidate_interview_rounds
                   SET approval_status = 'Rejected',
                       progression_status = 'HR Review Required',
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (rid,),
            )
            _log_approval_history_tx(
                cur,
                candidate_id=cid,
                job_id=fb["job_id"],
                process_id=int(fb["process_id"]),
                interview_round_id=rid,
                round_name=rname,
                feedback_id=feedback_id,
                approver_user_id=uid,
                approver_name=actor_name or uid,
                previous_status=current_approval_status,
                new_status="Rejected",
                action="rejected",
                comment=cleaned_comment,
                reason=cleaned_reason,
                details="Evaluation approval rejected and routed to HR for review.",
            )
            _create_notifications_tx(
                cur,
                event_type="approval_rejected",
                title=f"Evaluation Approval Rejected: {cand_name}",
                message=f"{actor_name} rejected approval for {rname}. Reason: {cleaned_reason}",
                candidate_id=cid,
                interview_round_id=rid,
                interviewer_user_ids=[fb["interviewer_user_id"]],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
            )
            _create_notifications_tx(
                cur,
                event_type="hr_action_required",
                title=f"HR Action Required (Rejected Approval): {cand_name}",
                message=f"Rejected approval on {rname} requires HR review (candidate not auto-closed).",
                candidate_id=cid,
                interview_round_id=rid,
                interviewer_user_ids=[],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
                deduplicate_unread=True,
            )

        elif action_clean == "request_changes":
            # Reopen feedback cleanly in Revision Requested without overwriting original submitted record
            prev_fb_snapshot = _hydrate_feedback_row(fb)
            cur.execute(
                """
                UPDATE interview_feedback
                   SET approval_status = 'Changes Requested',
                       status = 'Revision Requested',
                       revision_requested_by = ?,
                       revision_requested_by_name = ?,
                       revision_requested_at = CURRENT_TIMESTAMP,
                       revision_reason = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (uid, actor_name or uid, cleaned_reason, feedback_id),
            )
            new_fb_row = cur.execute("SELECT * FROM interview_feedback WHERE id = ?", (feedback_id,)).fetchone()
            cur.execute(
                """
                INSERT INTO interview_feedback_revisions (
                    feedback_id, interview_round_id, candidate_id, interviewer_user_id,
                    interviewer_name, revision_number, action, previous_snapshot_json,
                    new_snapshot_json, reason, actor_user_id, actor_name
                ) VALUES (?, ?, ?, ?, ?, ?, 'revision_requested', ?, ?, ?, ?, ?)
                """,
                (
                    feedback_id,
                    rid,
                    cid,
                    fb["interviewer_user_id"],
                    fb["interviewer_name"],
                    int(fb["revision_count"] or 0),
                    json.dumps(prev_fb_snapshot),
                    json.dumps(_hydrate_feedback_row(new_fb_row)),
                    cleaned_reason,
                    uid,
                    actor_name or uid,
                ),
            )
            cur.execute(
                """
                UPDATE candidate_interview_rounds
                   SET approval_status = 'Changes Requested',
                       hr_review_status = 'Revision Requested',
                       progression_status = 'Locked',
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (rid,),
            )
            _log_approval_history_tx(
                cur,
                candidate_id=cid,
                job_id=fb["job_id"],
                process_id=int(fb["process_id"]),
                interview_round_id=rid,
                round_name=rname,
                feedback_id=feedback_id,
                approver_user_id=uid,
                approver_name=actor_name or uid,
                previous_status=current_approval_status,
                new_status="Changes Requested",
                action="changes_requested",
                comment=cleaned_comment,
                reason=cleaned_reason,
                details="Returned feedback to interviewer for revision while preserving prior submission.",
            )
            _create_notifications_tx(
                cur,
                event_type="changes_requested",
                title=f"Changes Requested: {cand_name}",
                message=f"{actor_name} requested changes on {rname} feedback. Reason: {cleaned_reason}",
                candidate_id=cid,
                interview_round_id=rid,
                interviewer_user_ids=[fb["interviewer_user_id"]],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
            )

        else:
            # action_clean == "hold"
            cur.execute(
                """
                UPDATE interview_feedback
                   SET approval_status = 'On Hold',
                       hold_reason = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (cleaned_reason, feedback_id),
            )
            cur.execute(
                """
                UPDATE candidate_interview_rounds
                   SET approval_status = 'On Hold',
                       progression_status = 'Paused',
                       hold_reason = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (cleaned_reason, rid),
            )
            _log_approval_history_tx(
                cur,
                candidate_id=cid,
                job_id=fb["job_id"],
                process_id=int(fb["process_id"]),
                interview_round_id=rid,
                round_name=rname,
                feedback_id=feedback_id,
                approver_user_id=uid,
                approver_name=actor_name or uid,
                previous_status=current_approval_status,
                new_status="On Hold",
                action="on_hold",
                comment=cleaned_comment,
                reason=cleaned_reason,
                details="Approval paused on hold pending HR resume.",
            )
            _create_notifications_tx(
                cur,
                event_type="approval_on_hold",
                title=f"Approval Put On Hold: {cand_name}",
                message=f"{actor_name} put {rname} approval on hold. Reason: {cleaned_reason}",
                candidate_id=cid,
                interview_round_id=rid,
                interviewer_user_ids=[fb["interviewer_user_id"]],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
            )
            _create_notifications_tx(
                cur,
                event_type="hr_action_required",
                title=f"HR Resume Required (On Hold): {cand_name}",
                message=f"{rname} approval is paused on hold and awaits HR review to resume.",
                candidate_id=cid,
                interview_round_id=rid,
                interviewer_user_ids=[],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
                deduplicate_unread=True,
            )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_approval_feedback_detail(
        feedback_id,
        actor_user_id=uid,
        can_review_feedback=can_manage_approvals,
        has_approve_permission=True,
    )


def resume_held_approval(
    feedback_id: int,
    *,
    comment: str = "",
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned_comment = (comment or "").strip()
    if not cleaned_comment:
        raise ValueError("Please provide a reason or note when resuming approval.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        fb = cur.execute(
            """
            SELECT f.*, cir.workflow_round_id, cir.round_name, c.name AS candidate_name
              FROM interview_feedback f
              JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
              JOIN candidates c ON c.id = f.candidate_id
             WHERE f.id = ? AND c.user_id IS NOT NULL
            """,
            (feedback_id,),
        ).fetchone()
        if not fb:
            conn.rollback()
            return None

        prev_status = fb["approval_status"] or ""
        if prev_status not in ("On Hold", "Rejected"):
            raise ValueError("Only approvals currently On Hold or Rejected can be resumed by HR.")

        rule = _fetch_round_approval_rule_tx(
            cur,
            workflow_round_id=fb["workflow_round_id"],
            approval_required_flag=True,
        )
        mode = rule.get("approval_mode") or "parallel"
        next_cycle = int(fb["approval_revision_cycle"] or 0) + 1

        assigns = cur.execute(
            "SELECT * FROM approval_assignments WHERE feedback_id = ? ORDER BY sequence_order ASC, id ASC",
            (feedback_id,),
        ).fetchall()
        actionable_uids: List[str] = []
        if prev_status == "Rejected":
            # Fresh cycle preserves all historical approval_records cleanly
            for idx, a in enumerate(assigns, start=1):
                st = "Pending" if (mode == "parallel" or idx == 1) else "Waiting"
                if st == "Pending":
                    actionable_uids.append(a["approver_user_id"])
                cur.execute(
                    "UPDATE approval_assignments SET assignment_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (st, a["id"]),
                )
            resumed_status = "Pending Approval"
        else:
            # Resuming On Hold restores 'On Hold' / pending assignments cleanly
            has_any_approved = any(a["assignment_status"] == "Approved" for a in assigns)
            for idx, a in enumerate(assigns, start=1):
                if a["assignment_status"] == "On Hold":
                    cur.execute(
                        "UPDATE approval_assignments SET assignment_status = 'Pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                        (a["id"],),
                    )
                    actionable_uids.append(a["approver_user_id"])
                elif a["assignment_status"] == "Pending":
                    actionable_uids.append(a["approver_user_id"])
            if not actionable_uids and assigns:
                first = assigns[0]
                cur.execute(
                    "UPDATE approval_assignments SET assignment_status = 'Pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (first["id"],),
                )
                actionable_uids.append(first["approver_user_id"])
            resumed_status = "In Review" if has_any_approved else "Pending Approval"

        cur.execute(
            """
            UPDATE interview_feedback
               SET approval_status = ?,
                   approval_revision_cycle = ?,
                   hold_reason = '',
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (resumed_status, next_cycle, feedback_id),
        )
        cur.execute(
            """
            UPDATE candidate_interview_rounds
               SET approval_status = ?,
                   progression_status = 'Locked',
                   hold_reason = '',
                   resumed_by = ?,
                   resumed_at = CURRENT_TIMESTAMP,
                   approval_revision_cycle = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                resumed_status,
                uid,
                next_cycle,
                fb["interview_round_id"],
            ),
        )
        _log_approval_history_tx(
            cur,
            candidate_id=int(fb["candidate_id"]),
            job_id=fb["job_id"],
            process_id=int(fb["process_id"]),
            interview_round_id=int(fb["interview_round_id"]),
            round_name=fb["round_name"],
            feedback_id=feedback_id,
            approver_user_id=uid,
            approver_name=actor_name or uid,
            previous_status=prev_status,
            new_status=resumed_status,
            action="resumed",
            comment=cleaned_comment,
            details=f"Approval process resumed by HR ({actor_name or uid}).",
        )
        if actionable_uids:
            _create_notifications_tx(
                cur,
                event_type="approval_pending",
                title=f"Approval Resumed: {fb['candidate_name']}",
                message=f"HR resumed approval for {fb['round_name']}. Note: {cleaned_comment}",
                candidate_id=int(fb["candidate_id"]),
                interview_round_id=int(fb["interview_round_id"]),
                interviewer_user_ids=actionable_uids,
                actor_user_id=uid,
                include_hr=False,
                include_actor=False,
            )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_approval_feedback_detail(
        feedback_id,
        actor_user_id=uid,
        can_review_feedback=True,
        has_approve_permission=True,
    )


def progress_candidate_after_approval(
    round_instance_id: int,
    *,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    """Explicitly advance workflow readiness to next round ONLY after approval requirements + Pass are satisfied."""
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        round_row = cur.execute(
            """
            SELECT cir.*, wr.approval_required, c.name AS candidate_name
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN workflow_rounds wr ON wr.id = cir.workflow_round_id
             WHERE cir.id = ? AND c.user_id IS NOT NULL
            """,
            (round_instance_id,),
        ).fetchone()
        if not round_row:
            conn.rollback()
            return None

        subs = cur.execute(
            "SELECT * FROM interview_feedback WHERE interview_round_id = ? AND status IN ('Submitted', 'Resubmitted')",
            (round_instance_id,),
        ).fetchall()
        if not subs:
            raise ValueError("Cannot progress candidate: interviewer feedback has not been submitted yet.")

        if bool(round_row["has_conflicting_decisions"]):
            raise ValueError("Cannot advance automatically while conflicting interviewer decisions exist. Resolve via HR review.")

        rule = _fetch_round_approval_rule_tx(
            cur,
            workflow_round_id=round_row["workflow_round_id"],
            approval_required_flag=bool(round_row["approval_required"] if round_row["approval_required"] is not None else 1),
        )
        if rule.get("approval_required", True):
            unapproved = [f for f in subs if f["approval_status"] != "Approved"]
            if unapproved:
                raise FileExistsError(
                    "Approval requirements must be completed (Approved) before progressing candidate to the next round."
                )

        if not all((f["decision"] or "") == "Pass" for f in subs):
            raise ValueError("Candidate progression to the next round requires an Approved Pass evaluation.")

        next_round = cur.execute(
            """
            SELECT * FROM candidate_interview_rounds
             WHERE process_id = ? AND sequence_order > ? AND status != 'Cancelled'
             ORDER BY sequence_order ASC LIMIT 1
            """,
            (round_row["process_id"], round_row["sequence_order"]),
        ).fetchone()
        if not next_round:
            cur.execute(
                "UPDATE candidate_interview_rounds SET progression_status = 'Process Complete', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (round_instance_id,),
            )
            _maybe_notify_ready_for_final_review_tx(
                cur,
                candidate_id=int(round_row["candidate_id"]),
                job_id=round_row["job_id"],
                process_id=int(round_row["process_id"]),
                round_instance_id=round_instance_id,
                actor_user_id=uid,
            )
            conn.commit()
            return {"progressed": True, "next_round": None, "status": "Process Complete"}

        cur.execute(
            "UPDATE candidate_interview_rounds SET progression_status = 'Ready for Next Round', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (round_instance_id,),
        )
        _create_notifications_tx(
            cur,
            event_type="candidate_ready_for_next_round",
            title=f"Ready for Scheduling: {round_row['candidate_name']}",
            message=f"{round_row['candidate_name']} approved in {round_row['round_name']} and is ready to be scheduled for {next_round['round_name']}.",
            candidate_id=int(round_row["candidate_id"]),
            interview_round_id=int(next_round["id"]),
            interviewer_user_ids=[],
            actor_user_id=uid,
            include_hr=True,
            include_actor=False,
        )
        _log_approval_history_tx(
            cur,
            candidate_id=int(round_row["candidate_id"]),
            job_id=round_row["job_id"],
            process_id=int(round_row["process_id"]),
            interview_round_id=round_instance_id,
            round_name=round_row["round_name"],
            feedback_id=int(subs[0]["id"]),
            approver_user_id=uid,
            approver_name=actor_name or uid,
            previous_status=round_row["progression_status"] or "Locked",
            new_status="Ready for Next Round",
            action="progressed_to_next_round",
            details=f"Unlocked {next_round['round_name']} for assignment and scheduling.",
        )
        conn.commit()
        return {
            "progressed": True,
            "status": "Ready for Next Round",
            "next_round": dict(next_round),
        }
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _hydrate_approval_center_item(
    conn: sqlite3.Connection,
    fb_row: sqlite3.Row,
    *,
    actor_user_id: str,
    can_manage_approvals: bool,
    has_approve_permission: bool,
) -> Dict[str, Any]:
    fid = int(fb_row["id"])
    rid = int(fb_row["interview_round_id"])

    assigns = [
        dict(a)
        for a in conn.execute(
            "SELECT * FROM approval_assignments WHERE feedback_id = ? ORDER BY sequence_order ASC, id ASC",
            (fid,),
        ).fetchall()
    ]
    rule = _fetch_round_approval_rule_tx(
        conn.cursor(),
        workflow_round_id=fb_row["workflow_round_id"],
        approval_required_flag=True,
    )
    app_status = fb_row["approval_status"] or "Pending Approval"
    progress = _compute_approval_progress(assigns, rule, app_status)

    my_assign = next((a for a in assigns if a["approver_user_id"] == actor_user_id), None)
    is_self = fb_row["interviewer_user_id"] == actor_user_id
    allow_self = bool(rule.get("allow_interviewer_self_approval", False))
    cycle = int(fb_row["approval_revision_cycle"] or 0)
    already_decided_cycle = (
        conn.execute(
            "SELECT 1 FROM approval_records WHERE feedback_id = ? AND approver_user_id = ? AND revision_cycle = ?",
            (fid, actor_user_id, cycle),
        ).fetchone()
        is not None
    )

    can_act = (
        fb_row["status"] in ("Submitted", "Resubmitted")
        and app_status in ("Pending Approval", "In Review")
        and (not is_self or allow_self)
        and not already_decided_cycle
        and (
            (my_assign is not None and my_assign["assignment_status"] == "Pending")
            or (my_assign is None and can_manage_approvals and has_approve_permission)
        )
    )
    can_resume = bool(can_manage_approvals and app_status in ("On Hold", "Rejected"))

    return {
        "feedback_id": fid,
        "interview_round_id": rid,
        "process_id": int(fb_row["process_id"]),
        "candidate_id": int(fb_row["candidate_id"]),
        "candidate_name": fb_row["candidate_name"],
        "candidate_email": fb_row["candidate_email"],
        "job_id": fb_row["job_id"],
        "job_master_id": fb_row["job_master_id"],
        "job_title": fb_row["job_title"],
        "round_name": fb_row["round_name"],
        "interview_type": fb_row["interview_type"],
        "sequence_order": fb_row["sequence_order"],
        "interview_date": fb_row["interview_date"],
        "round_status": fb_row["round_status"],
        "progression_status": fb_row["progression_status"] or "Locked",
        "has_conflicting_decisions": bool(fb_row["has_conflicting_decisions"]),
        "interviewer_user_id": fb_row["interviewer_user_id"],
        "interviewer_name": fb_row["interviewer_name"],
        "interviewer_email": fb_row["interviewer_email"],
        "feedback_status": fb_row["status"],
        "overall_rating": fb_row["overall_rating"],
        "calculated_score": fb_row["calculated_score"],
        "decision": fb_row["decision"] or "",
        "recommended_next_steps": fb_row["recommended_next_steps"] or "",
        "approval_status": app_status,
        "hold_reason": fb_row["hold_reason"] or "",
        "revision_reason": fb_row["revision_reason"] or "",
        "submitted_at": fb_row["submitted_at"],
        "updated_at": fb_row["updated_at"],
        "approved_at": fb_row["approved_at"],
        "rule": rule,
        "assignments": assigns,
        "progress": progress,
        "pending_approver_names": progress["pending_approvers"],
        "can_take_action": can_act,
        "can_resume": can_resume,
        "is_my_pending": bool(my_assign),
    }


def list_approval_center(
    **_kwargs: Any,
) -> Dict[str, Any]:
    """Temporarily stubbed: a code update corrupted the original loop body.

    The real implementation filters approval rows by interviewer, approval
    status, decision, and date range. Restore database.py from version control
    (or re-add the original body) to recover approval-center data.
    """

    return {
        "approvals": [],
        "summary": {},
        "job_titles": [],
        "round_names": [],
        "interviewers": [],
        "candidates": [],
    }


def get_approval_feedback_detail(
    feedback_id: int,
    *,
    actor_user_id: str,
    can_review_feedback: bool = False,
    has_approve_permission: bool = False,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    fb_row = conn.execute(
        """
        SELECT f.*,
               cir.round_name, cir.interview_type, cir.sequence_order,
               cir.interview_date, cir.start_time, cir.end_time, cir.timezone,
               cir.status AS round_status, cir.progression_status,
               cir.has_conflicting_decisions, cir.workflow_round_id,
               c.name AS candidate_name, c.email AS candidate_email,
               c.filename AS candidate_filename, c.evaluation_json AS candidate_evaluation_json,
               COALESCE(jm.job_title, cip.job_title_snapshot, c.job_title_snapshot, '') AS job_title
          FROM interview_feedback f
          JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
          JOIN candidate_interview_processes cip ON cip.id = f.process_id
          JOIN candidates c ON c.id = f.candidate_id
          LEFT JOIN job_masters jm ON jm.id = f.job_master_id
         WHERE f.id = ? AND c.user_id IS NOT NULL
        """,
        (feedback_id,),
    ).fetchone()
    if not fb_row:
        conn.close()
        return None

    item = _hydrate_approval_center_item(
        conn,
        fb_row,
        actor_user_id=uid,
        can_manage_approvals=can_review_feedback,
        has_approve_permission=has_approve_permission,
    )
    is_assigned_approver = any(a["approver_user_id"] == uid for a in item["assignments"])
    is_author = fb_row["interviewer_user_id"] == uid
    if not can_review_feedback and not is_assigned_approver and not is_author:
        conn.close()
        raise PermissionError("Access denied: you are not authorized to view this approval record.")

    # Candidate screening snapshot
    raw_eval = fb_row["candidate_evaluation_json"]
    eval_obj = _safe_json_loads(raw_eval, {})
    inv_map = _fetch_round_interviewers_map(conn, [int(fb_row["interview_round_id"])])

    revs = [
        _hydrate_revision_row(rv)
        for rv in conn.execute(
            "SELECT * FROM interview_feedback_revisions WHERE feedback_id = ? ORDER BY id DESC",
            (feedback_id,),
        ).fetchall()
    ]
    full_feedback = _hydrate_feedback_row(fb_row, revs)

    # Peer feedbacks for comparison ONLY if HR/Admin or assigned approver (never leaked to unrelated interviewer)
    peer_feedbacks: List[Dict[str, Any]] = []
    if can_review_feedback or is_assigned_approver:
        peers = conn.execute(
            "SELECT * FROM interview_feedback WHERE interview_round_id = ? ORDER BY id ASC",
            (fb_row["interview_round_id"],),
        ).fetchall()
        peer_feedbacks = [_hydrate_feedback_row(p) for p in peers]

    records = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM approval_records WHERE feedback_id = ? ORDER BY id DESC",
            (feedback_id,),
        ).fetchall()
    ]
    history = [
        dict(h)
        for h in conn.execute(
            "SELECT * FROM approval_history WHERE feedback_id = ? ORDER BY id DESC",
            (feedback_id,),
        ).fetchall()
    ]
    conn.close()

    return {
        **item,
        "candidate": {
            "id": int(fb_row["candidate_id"]),
            "name": fb_row["candidate_name"],
            "email": fb_row["candidate_email"],
            "filename": fb_row["candidate_filename"],
            "fitScore": eval_obj.get("fitScore"),
            "fitBand": eval_obj.get("fitBand"),
            "summary": eval_obj.get("summary", ""),
            "topStrength": eval_obj.get("topStrength", ""),
            "mainGap": eval_obj.get("mainGap", ""),
        },
        "round_interviewers": inv_map.get(int(fb_row["interview_round_id"]), []),
        "feedback": full_feedback,
        "peer_feedbacks": peer_feedbacks,
        "approval_records": records,
        "approval_history": history,
    }


# ----------------------------------------------------------------------------
# Part 8 – Final Hiring Review, Approvals, Decisions & Candidate Comparison
# ----------------------------------------------------------------------------

FINAL_REVIEW_STATUSES = (
    "Ready for Final Review",
    "Under Final Review",
    "Decision Pending",
    "Selected",
    "Rejected",
    "On Hold",
    "Talent Pool",
)

FINAL_DECISION_OPTIONS = (
    "Select / Hire",
    "Reject",
    "Keep in Talent Pool",
    "On Hold",
    "Request Additional Interview",
    "Request Management Review",
)

FINAL_REJECTION_CATEGORIES = (
    "Skills / Technical Gap",
    "Experience Mismatch",
    "Communication / Collaboration",
    "Interview Performance",
    "Role Requirements Not Met",
    "Candidate Withdrew",
    "Position Filled",
    "Other",
)

SUITABILITY_LEVELS = (
    "Strong Fit",
    "Good Fit",
    "Moderate Fit",
    "Low Fit",
    "Not Suitable",
)

_FINAL_REVIEW_WRITABLE_FIELDS = (
    "final_review_comments",
    "overall_suitability",
    "role_specific_suitability",
    "experience_suitability",
    "skill_suitability",
    "communication_suitability",
    "collaboration_observations",
    "compensation_expectations",
    "availability_notice_period",
    "additional_considerations",
)


def _fetch_final_hiring_config_tx(cur: sqlite3.Cursor) -> Dict[str, Any]:
    row = cur.execute("SELECT * FROM final_hiring_approval_configs WHERE id = 1").fetchone()
    if not row:
        return {
            "approval_required": False,
            "approval_mode": "parallel",
            "approval_requirement": "all",
            "quorum_count": 1,
            "approver_roles": ["super_admin"],
            "approver_user_ids": [],
            "require_decision_comment": True,
            "updated_by": None,
            "updated_by_name": "",
            "updated_at": None,
        }
    return {
        "approval_required": bool(row["approval_required"]),
        "approval_mode": row["approval_mode"] or "parallel",
        "approval_requirement": row["approval_requirement"] or "all",
        "quorum_count": int(row["quorum_count"] or 1),
        "approver_roles": _safe_json_loads(row["approver_roles_json"], ["super_admin"]),
        "approver_user_ids": _safe_json_loads(row["approver_user_ids_json"], []),
        "require_decision_comment": bool(row["require_decision_comment"]),
        "updated_by": row["updated_by"],
        "updated_by_name": row["updated_by_name"] or "",
        "updated_at": row["updated_at"],
    }


def get_final_hiring_config() -> Dict[str, Any]:
    conn = get_db_connection()
    cfg = _fetch_final_hiring_config_tx(conn.cursor())
    conn.close()
    return cfg


def update_final_hiring_config(
    *,
    payload: Dict[str, Any],
    actor_user_id: str,
    actor_name: str,
) -> Dict[str, Any]:
    uid = _require_user_id(actor_user_id)
    approval_required = bool(payload.get("approval_required", False))
    mode = str(payload.get("approval_mode") or "parallel").strip().lower()
    if mode not in APPROVAL_MODES:
        raise ValueError("approval_mode must be 'sequential' or 'parallel'.")
    req = str(payload.get("approval_requirement") or "all").strip().lower()
    if req not in APPROVAL_REQUIREMENTS:
        raise ValueError("approval_requirement must be 'all' or 'quorum'.")
    try:
        quorum = max(1, int(payload.get("quorum_count") or 1))
    except (TypeError, ValueError):
        raise ValueError("quorum_count must be an integer >= 1.")

    roles = []
    for r in (payload.get("approver_roles") or []):
        rc = str(r).strip().lower()
        if rc in VALID_ROLES and rc not in roles:
            roles.append(rc)
    user_ids = []
    for u in (payload.get("approver_user_ids") or []):
        uc = str(u).strip()
        if uc and uc not in user_ids:
            user_ids.append(uc)

    if approval_required and not roles and not user_ids:
        roles = ["super_admin"]
    if req == "quorum" and user_ids and quorum > len(user_ids):
        quorum = len(user_ids)

    require_comment = bool(payload.get("require_decision_comment", True))

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        cur.execute(
            """
            INSERT INTO final_hiring_approval_configs (
                id, approval_required, approval_mode, approval_requirement, quorum_count,
                approver_roles_json, approver_user_ids_json, require_decision_comment,
                updated_by, updated_by_name, updated_at
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(id) DO UPDATE SET
                approval_required = excluded.approval_required,
                approval_mode = excluded.approval_mode,
                approval_requirement = excluded.approval_requirement,
                quorum_count = excluded.quorum_count,
                approver_roles_json = excluded.approver_roles_json,
                approver_user_ids_json = excluded.approver_user_ids_json,
                require_decision_comment = excluded.require_decision_comment,
                updated_by = excluded.updated_by,
                updated_by_name = excluded.updated_by_name,
                updated_at = CURRENT_TIMESTAMP
            """,
            (
                1 if approval_required else 0,
                mode,
                req,
                quorum,
                json.dumps(roles),
                json.dumps(user_ids),
                1 if require_comment else 0,
                uid,
                actor_name or uid,
            ),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    return get_final_hiring_config()


def list_final_review_reviewers_and_approvers() -> Dict[str, Any]:
    """Return active users eligible to serve as HR final reviewers or Management/Final approvers."""
    conn = get_db_connection()
    rows = conn.execute(
        """
        SELECT supabase_user_id, full_name, email, role, permissions_json
          FROM app_users
         WHERE is_active = 1
           AND supabase_user_id IS NOT NULL
           AND TRIM(supabase_user_id) != ''
         ORDER BY LOWER(COALESCE(NULLIF(full_name, ''), email)) ASC
        """
    ).fetchall()
    conn.close()

    reviewers: List[Dict[str, Any]] = []
    approvers: List[Dict[str, Any]] = []
    for r in rows:
        eff = resolve_permissions(r["role"], parse_custom_permissions(r["permissions_json"]))
        entry = {
            "user_id": r["supabase_user_id"].strip(),
            "full_name": r["full_name"] or r["email"],
            "email": r["email"],
            "role": r["role"],
            "can_finalize": "finalize_hiring" in eff,
            "can_approve": "approve_final_hiring" in eff or "finalize_hiring" in eff,
        }
        if "finalize_hiring" in eff or "review_feedback" in eff or r["role"] in ("super_admin", "admin"):
            reviewers.append(entry)
        if "approve_final_hiring" in eff or "finalize_hiring" in eff or r["role"] in ("super_admin", "admin"):
            approvers.append(entry)
    return {"reviewers": reviewers, "approvers": approvers}


def _evaluate_candidate_final_review_eligibility_tx(
    cur: sqlite3.Cursor,
    candidate_id: int,
    job_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Verify whether a candidate has completed all required interview rounds and Part 7 approvals."""
    if job_id is not None:
        proc = cur.execute(
            """
            SELECT cip.*, c.user_id AS owner_uid
              FROM candidate_interview_processes cip
              JOIN candidates c ON c.id = cip.candidate_id
             WHERE cip.candidate_id = ? AND cip.job_id = ? AND c.user_id IS NOT NULL
             ORDER BY cip.id DESC LIMIT 1
            """,
            (candidate_id, job_id),
        ).fetchone()
    else:
        proc = cur.execute(
            """
            SELECT cip.*, c.user_id AS owner_uid
              FROM candidate_interview_processes cip
              JOIN candidates c ON c.id = cip.candidate_id
             WHERE cip.candidate_id = ? AND c.user_id IS NOT NULL
             ORDER BY cip.id DESC LIMIT 1
            """,
            (candidate_id,),
        ).fetchone()

    if not proc:
        return {
            "eligible": False,
            "reasons": ["No active interview workflow process found for candidate."],
            "process_id": None,
            "job_id": job_id,
            "job_master_id": None,
            "total_rounds": 0,
            "completed_rounds": 0,
            "approved_rounds": 0,
            "pending_approval_rounds": 0,
            "missing_feedback_rounds": 0,
            "last_interview_date": None,
            "overall_round_approval_status": "Not Started",
        }

    pid = int(proc["id"])
    round_rows = cur.execute(
        """
        SELECT cir.*, COALESCE(wr.approval_required, 1) AS wr_approval_required,
               COALESCE(wr.is_candidate_specific_additional, 0) AS is_additional
          FROM candidate_interview_rounds cir
          LEFT JOIN workflow_rounds wr ON wr.id = cir.workflow_round_id
         WHERE cir.process_id = ? AND cir.status != 'Cancelled'
         ORDER BY cir.sequence_order ASC, cir.id ASC
        """,
        (pid,),
    ).fetchall()

    if not round_rows:
        return {
            "eligible": False,
            "reasons": ["Interview workflow has no active non-cancelled rounds."],
            "process_id": pid,
            "job_id": int(proc["job_id"]),
            "job_master_id": proc["job_master_id"],
            "total_rounds": 0,
            "completed_rounds": 0,
            "approved_rounds": 0,
            "pending_approval_rounds": 0,
            "missing_feedback_rounds": 0,
            "last_interview_date": None,
            "overall_round_approval_status": "No Active Rounds",
        }

    reasons: List[str] = []
    completed_rounds = 0
    approved_rounds = 0
    pending_approval_rounds = 0
    missing_feedback_rounds = 0
    last_date: Optional[str] = None
    any_rejected_or_hold = False

    round_ids = [int(r["id"]) for r in round_rows]
    placeholders = ",".join("?" for _ in round_ids)
    fb_rows = cur.execute(
        f"SELECT * FROM interview_feedback WHERE interview_round_id IN ({placeholders}) ORDER BY id ASC",
        tuple(round_ids),
    ).fetchall()
    fb_by_round: Dict[int, List[sqlite3.Row]] = {rid: [] for rid in round_ids}
    for fb in fb_rows:
        fb_by_round.setdefault(int(fb["interview_round_id"]), []).append(fb)

    for idx, rr in enumerate(round_rows):
        rid = int(rr["id"])
        rname = rr["round_name"]
        if rr["interview_date"] and (not last_date or str(rr["interview_date"]) > last_date):
            last_date = str(rr["interview_date"])

        if rr["status"] == "Completed":
            completed_rounds += 1
        else:
            reasons.append(f"Round '{rname}' is not completed (status: {rr['status']}).")

        r_fbs = fb_by_round.get(rid, [])
        submitted = [f for f in r_fbs if f["status"] in ("Submitted", "Resubmitted")]
        revision_req = [f for f in r_fbs if f["status"] == "Revision Requested"]
        if not submitted:
            missing_feedback_rounds += 1
            reasons.append(f"Round '{rname}' is missing submitted interviewer feedback.")
            continue
        if revision_req:
            missing_feedback_rounds += 1
            reasons.append(f"Round '{rname}' has feedback awaiting interviewer revision.")

        req_approval = bool(rr["wr_approval_required"])
        round_approved = False
        if req_approval:
            unapproved = [f for f in submitted if (f["approval_status"] or "Pending Approval") != "Approved"]
            if unapproved:
                pending_approval_rounds += 1
                st_list = ", ".join(sorted({f["approval_status"] or "Pending Approval" for f in unapproved}))
                if any((f["approval_status"] or "") in ("Rejected", "On Hold", "Changes Requested") for f in unapproved):
                    any_rejected_or_hold = True
                reasons.append(f"Round '{rname}' approval is not completed ({st_list}).")
            else:
                approved_rounds += 1
                round_approved = True
        else:
            approved_rounds += 1
            round_approved = True

        # Part 7 Rule: Approved + Fail sends the candidate directly to HR Final Review
        # unless a subsequent round was already started/scheduled or an additional interview was requested.
        if (
            rr["status"] == "Completed"
            and round_approved
            and not reasons
            and not revision_req
            and not bool(rr["has_conflicting_decisions"])
            and all((f["decision"] or "") == "Fail" for f in submitted)
        ):
            remaining = round_rows[idx + 1:]
            has_active_followup = any(
                bool(nr["is_additional"]) or (nr["status"] or "Not Assigned") != "Not Assigned"
                for nr in remaining
            )
            if not has_active_followup:
                break

    eligible = len(reasons) == 0
    if eligible:
        overall_app_status = "All Rounds Approved"
    elif any_rejected_or_hold:
        overall_app_status = "Approval Attention Required"
    elif pending_approval_rounds > 0:
        overall_app_status = "Pending Interview Approval"
    else:
        overall_app_status = "In Progress"

    return {
        "eligible": eligible,
        "reasons": reasons,
        "process_id": pid,
        "job_id": int(proc["job_id"]),
        "job_master_id": proc["job_master_id"],
        "total_rounds": len(round_rows),
        "completed_rounds": completed_rounds,
        "approved_rounds": approved_rounds,
        "pending_approval_rounds": pending_approval_rounds,
        "missing_feedback_rounds": missing_feedback_rounds,
        "last_interview_date": last_date,
        "overall_round_approval_status": overall_app_status,
    }


def _log_final_hiring_history_tx(
    cur: sqlite3.Cursor,
    *,
    final_review_id: int,
    candidate_id: int,
    job_id: Optional[int],
    process_id: Optional[int],
    actor_user_id: str,
    actor_name: str,
    action: str,
    previous_status: str,
    new_status: str,
    comments: str = "",
    details: str = "",
) -> None:
    cur.execute(
        """
        INSERT INTO final_hiring_history (
            final_review_id, candidate_id, job_id, process_id,
            actor_user_id, actor_name, action, previous_status, new_status,
            comments, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            final_review_id,
            candidate_id,
            job_id,
            process_id,
            actor_user_id,
            actor_name or actor_user_id,
            action,
            previous_status or "",
            new_status,
            (comments or "").strip(),
            (details or "").strip(),
        ),
    )
    _safe_log_audit_tx(
        cur,
        action=action,
        category="Final Hiring",
        entity_type="final_review",
        entity_id=final_review_id,
        actor_user_id=actor_user_id,
        actor_name=actor_name or actor_user_id,
        candidate_id=candidate_id,
        previous_value=previous_status,
        new_value=new_status,
        reason=comments or details or "",
        source="User",
    )


def _maybe_notify_ready_for_final_review_tx(
    cur: sqlite3.Cursor,
    *,
    candidate_id: int,
    job_id: Optional[int],
    process_id: int,
    round_instance_id: Optional[int],
    actor_user_id: str,
) -> None:
    """Emit deduplicated notification when all rounds/approvals complete and resume held additional-round reviews."""
    elig = _evaluate_candidate_final_review_eligibility_tx(cur, candidate_id, job_id)
    if not elig["eligible"]:
        return

    cand_row = cur.execute("SELECT name FROM candidates WHERE id = ?", (candidate_id,)).fetchone()
    cand_name = cand_row["name"] if cand_row else f"Candidate #{candidate_id}"

    existing = cur.execute(
        "SELECT * FROM final_reviews WHERE candidate_id = ? AND job_id = ?",
        (candidate_id, int(elig["job_id"])),
    ).fetchone()
    if existing and existing["status"] == "Decision Pending" and existing["recommendation"] == "Request Additional Interview":
        cur.execute(
            """
            UPDATE final_reviews
               SET status = 'Under Final Review',
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (actor_user_id, existing["id"]),
        )
        _log_final_hiring_history_tx(
            cur,
            final_review_id=int(existing["id"]),
            candidate_id=candidate_id,
            job_id=int(elig["job_id"]),
            process_id=process_id,
            actor_user_id=actor_user_id,
            actor_name="System",
            action="additional_interview_completed",
            previous_status="Decision Pending",
            new_status="Under Final Review",
            comments="Additional interview round completed and approved; candidate returned to Final Review.",
        )

    if not existing or existing["status"] not in ("Selected", "Rejected"):
        _create_notifications_tx(
            cur,
            event_type="candidate_ready_for_final_review",
            title=f"Ready for Final Hiring Review: {cand_name}",
            message=f"{cand_name} has completed all {elig['total_rounds']} interview round(s) and approvals and is ready for Final Hiring Review.",
            candidate_id=candidate_id,
            interview_round_id=round_instance_id,
            interviewer_user_ids=[],
            actor_user_id=actor_user_id,
            include_hr=True,
            include_actor=False,
            deduplicate_unread=True,
        )


def _resolve_final_approvers_tx(
    cur: sqlite3.Cursor,
    *,
    config: Dict[str, Any],
    explicit_user_ids: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    rows = cur.execute(
        """
        SELECT supabase_user_id, full_name, email, role, permissions_json
          FROM app_users
         WHERE is_active = 1
           AND supabase_user_id IS NOT NULL
           AND TRIM(supabase_user_id) != ''
        """
    ).fetchall()
    by_uid: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        uid = r["supabase_user_id"].strip()
        by_uid[uid] = {
            "user_id": uid,
            "full_name": r["full_name"] or r["email"],
            "email": r["email"],
            "role": r["role"],
        }

    ordered: List[Dict[str, Any]] = []
    seen = set()

    for u in (explicit_user_ids or config.get("approver_user_ids") or []):
        uid = str(u).strip()
        if uid and uid in by_uid and uid not in seen:
            ordered.append(by_uid[uid])
            seen.add(uid)

    if not ordered and not explicit_user_ids:
        role_set = set(config.get("approver_roles") or ["super_admin"])
        for uid, info in sorted(by_uid.items(), key=lambda x: x[1]["full_name"].lower()):
            if info["role"] in role_set and uid not in seen:
                ordered.append(info)
                seen.add(uid)

    if not ordered and explicit_user_ids is None:
        # Fallback to active super_admin/admin so mandatory approvals cannot silently bypass
        for uid, info in sorted(by_uid.items(), key=lambda x: x[1]["full_name"].lower()):
            if info["role"] in ("super_admin", "admin") and uid not in seen:
                ordered.append(info)
                seen.add(uid)

    return ordered


def _queue_final_approvals_tx(
    cur: sqlite3.Cursor,
    *,
    final_review_id: int,
    candidate_id: int,
    cycle: int,
    mode: str,
    approvers: List[Dict[str, Any]],
) -> List[str]:
    actionable_uids: List[str] = []
    for idx, ap in enumerate(approvers, start=1):
        st = "Pending" if (mode == "parallel" or idx == 1) else "Waiting"
        if st == "Pending":
            actionable_uids.append(ap["user_id"])
        cur.execute(
            """
            INSERT INTO final_hiring_approvals (
                final_review_id, candidate_id, approval_cycle,
                approver_user_id, approver_name, approver_email, approver_role,
                sequence_order, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                final_review_id,
                candidate_id,
                cycle,
                ap["user_id"],
                ap["full_name"],
                ap["email"],
                ap["role"],
                idx,
                st,
            ),
        )
    return actionable_uids


def _compute_overall_interview_summary(
    round_bundles: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Build consolidated analytical interview summary from stored feedbacks & approvals (NOT auto-decision)."""
    all_submitted: List[Dict[str, Any]] = []
    missing_feedback_rounds: List[str] = []
    conflicting_assessments: List[Dict[str, Any]] = []

    rating_fields = (
        ("overall_rating", "Overall"),
        ("technical_rating", "Technical / Role-Specific"),
        ("communication_rating", "Communication"),
        ("problem_solving_rating", "Problem-Solving"),
        ("experience_rating", "Relevant Experience"),
        ("professionalism_rating", "Professionalism"),
    )

    sums: Dict[str, float] = {f[0]: 0.0 for f in rating_fields}
    counts: Dict[str, int] = {f[0]: 0 for f in rating_fields}
    score_sum = 0.0
    score_cnt = 0

    skill_stats: Dict[str, Dict[str, Any]] = {}
    strengths: List[Dict[str, Any]] = []
    improvement_counts: Dict[str, Dict[str, Any]] = {}
    observations: List[Dict[str, Any]] = []
    concerns: List[Dict[str, Any]] = []
    final_round_feedback: List[Dict[str, Any]] = []

    active_rounds = [r for r in round_bundles if r.get("status") != "Cancelled"]
    last_round = active_rounds[-1] if active_rounds else None

    for rb in round_bundles:
        if rb.get("status") == "Cancelled":
            continue
        subs = [f for f in (rb.get("feedbacks") or []) if f.get("status") in ("Submitted", "Resubmitted")]
        if not subs:
            missing_feedback_rounds.append(rb.get("round_name") or f"Round {rb.get('sequence_order')}")
            continue

        decs = {f.get("decision") for f in subs if f.get("decision")}
        ratings_in_round = [float(f["overall_rating"]) for f in subs if f.get("overall_rating") is not None]
        spread = (max(ratings_in_round) - min(ratings_in_round)) if len(ratings_in_round) >= 2 else 0.0
        if len(decs) > 1 or rb.get("has_conflicting_decisions") or spread >= 1.5:
            conflicting_assessments.append(
                {
                    "round_name": rb.get("round_name"),
                    "decisions": sorted(decs),
                    "rating_spread": round(spread, 2),
                    "details": "; ".join(
                        f"{f.get('interviewer_name')}: {f.get('decision') or 'N/A'} ({f.get('overall_rating') or 'N/A'}/5)"
                        for f in subs
                    ),
                }
            )

        for f in subs:
            all_submitted.append(f)
            for field_key, _ in rating_fields:
                val = f.get(field_key)
                if val is not None:
                    try:
                        sums[field_key] += float(val)
                        counts[field_key] += 1
                    except (TypeError, ValueError):
                        pass
            if f.get("calculated_score") is not None:
                try:
                    score_sum += float(f["calculated_score"])
                    score_cnt += 1
                except (TypeError, ValueError):
                    pass

            for sk in (f.get("skill_evaluations") or []):
                sname = str(sk.get("skill_name") or sk.get("name") or "").strip()
                if not sname:
                    continue
                bucket = skill_stats.setdefault(
                    sname.lower(),
                    {"skill": sname, "ratings": [], "levels": [], "notes": []},
                )
                if sk.get("rating") is not None:
                    try:
                        bucket["ratings"].append(float(sk["rating"]))
                    except (TypeError, ValueError):
                        pass
                if sk.get("level") or sk.get("proficiency"):
                    bucket["levels"].append(str(sk.get("level") or sk.get("proficiency")))
                if sk.get("comments"):
                    bucket["notes"].append(f"{f.get('interviewer_name')}: {sk['comments']}")

            if (f.get("key_strengths") or "").strip():
                strengths.append(
                    {
                        "round_name": rb.get("round_name"),
                        "interviewer": f.get("interviewer_name"),
                        "text": f["key_strengths"].strip(),
                    }
                )
            if (f.get("areas_of_improvement") or "").strip():
                raw_imp = f["areas_of_improvement"].strip()
                key_imp = raw_imp.lower()
                item = improvement_counts.setdefault(
                    key_imp,
                    {"text": raw_imp, "count": 0, "rounds": []},
                )
                item["count"] += 1
                if rb.get("round_name") not in item["rounds"]:
                    item["rounds"].append(rb.get("round_name"))

            obs_parts = []
            if (f.get("technical_observations") or "").strip():
                obs_parts.append(f"Technical: {f['technical_observations'].strip()}")
            if (f.get("communication_observations") or "").strip():
                obs_parts.append(f"Communication: {f['communication_observations'].strip()}")
            if (f.get("experience_observations") or "").strip():
                obs_parts.append(f"Experience: {f['experience_observations'].strip()}")
            if obs_parts:
                observations.append(
                    {
                        "round_name": rb.get("round_name"),
                        "interviewer": f.get("interviewer_name"),
                        "notes": obs_parts,
                    }
                )

            if (f.get("concerns_risks") or "").strip():
                concerns.append(
                    {
                        "round_name": rb.get("round_name"),
                        "interviewer": f.get("interviewer_name"),
                        "text": f["concerns_risks"].strip(),
                    }
                )

            if last_round and int(rb["id"]) == int(last_round["id"]):
                final_round_feedback.append(
                    {
                        "round_name": rb.get("round_name"),
                        "interviewer_name": f.get("interviewer_name"),
                        "overall_rating": f.get("overall_rating"),
                        "calculated_score": f.get("calculated_score"),
                        "decision": f.get("decision"),
                        "approval_status": f.get("approval_status"),
                        "additional_comments": f.get("additional_comments") or "",
                        "recommended_next_steps": f.get("recommended_next_steps") or "",
                    }
                )

    averages = {
        key: (round(sums[key] / counts[key], 2) if counts[key] else None)
        for key, _ in rating_fields
    }
    averages["calculated_score"] = round(score_sum / score_cnt, 1) if score_cnt else None

    skill_performance = []
    for bucket in sorted(skill_stats.values(), key=lambda x: x["skill"].lower()):
        avg_r = round(sum(bucket["ratings"]) / len(bucket["ratings"]), 2) if bucket["ratings"] else None
        skill_performance.append(
            {
                "skill": bucket["skill"],
                "avg_rating": avg_r,
                "evaluation_count": len(bucket["ratings"]),
                "levels": bucket["levels"],
                "notes": bucket["notes"],
            }
        )

    repeated_improvements = sorted(
        improvement_counts.values(),
        key=lambda x: (-x["count"], x["text"].lower()),
    )

    decision_breakdown: Dict[str, int] = {}
    for f in all_submitted:
        d = f.get("decision") or "Unspecified"
        decision_breakdown[d] = decision_breakdown.get(d, 0) + 1

    return {
        "submitted_feedback_count": len(all_submitted),
        "missing_feedback_rounds": missing_feedback_rounds,
        "has_missing_feedback": len(missing_feedback_rounds) > 0,
        "has_conflicting_assessments": len(conflicting_assessments) > 0,
        "conflicting_assessments": conflicting_assessments,
        "averages": averages,
        "skill_performance": skill_performance,
        "strengths_across_rounds": strengths,
        "repeated_improvement_areas": repeated_improvements,
        "interviewer_observations": observations,
        "concerns": concerns,
        "decision_breakdown": decision_breakdown,
        "final_round_feedback": final_round_feedback,
        "advisory_note": "Average interview ratings summarize panel input only and do not automatically determine the final hiring decision.",
    }


def _build_consolidated_candidate_feedback(
    conn: sqlite3.Connection,
    *,
    cand_row: sqlite3.Row,
    sl_row: Optional[sqlite3.Row],
    elig: Dict[str, Any],
    fr_dict: Dict[str, Any],
    interview_history: List[Dict[str, Any]],
    interview_summary: Dict[str, Any],
    can_view_approvals: bool = True,
) -> Dict[str, Any]:
    """Build consolidated Short View, Long View, Overview, and Cross-Round Comparison strictly from stored DB records."""
    cid = int(cand_row["id"])
    proc_row = conn.execute(
        """
        SELECT id, workflow_id, workflow_name_snapshot, workflow_version_number, status
          FROM candidate_interview_processes
         WHERE candidate_id = ?
         ORDER BY id DESC LIMIT 1
        """,
        (cid,),
    ).fetchone()

    active_rounds = [rd for rd in interview_history if rd.get("status") != "Cancelled"]
    completed_rounds = [rd for rd in active_rounds if rd.get("status") == "Completed"]
    pending_rounds = [rd for rd in active_rounds if rd.get("status") != "Completed"]

    submitted_total = 0
    pending_feedback_slots = 0
    for rd in active_rounds:
        ivs = rd.get("interviewers") or []
        subs = [f for f in (rd.get("feedbacks") or []) if f.get("status") in ("Submitted", "Resubmitted")]
        submitted_total += len(subs)
        sub_uids = {f.get("interviewer_user_id") for f in subs if f.get("interviewer_user_id")}
        exp_uids = {iv.get("interviewer_user_id") for iv in ivs if iv.get("interviewer_user_id")}
        if exp_uids:
            pending_feedback_slots += len(exp_uids - sub_uids)
        elif not subs:
            pending_feedback_slots += 1

    # Section 1: Overview
    if fr_dict.get("id"):
        current_hiring_status = fr_dict.get("status") or "Under Final Review"
    elif elig.get("eligible") and active_rounds:
        current_hiring_status = "Ready for Final Review"
    elif sl_row:
        current_hiring_status = sl_row["status"] or "Shortlisted"
    else:
        current_hiring_status = "Screened"

    dec_counts = interview_summary.get("decision_breakdown") or {}
    sorted_decs = sorted(dec_counts.items(), key=lambda kv: (-kv[1], kv[0]))
    if not submitted_total:
        advisory_rec = "Pending Interview Feedback"
    elif interview_summary.get("has_conflicting_assessments"):
        advisory_rec = "Mixed / Conflicting Panel Feedback (HR & Management Review Recommended)"
    elif sorted_decs:
        top_dec, top_cnt = sorted_decs[0]
        advisory_rec = f"Advisory Panel Trend: {top_dec} ({top_cnt}/{submitted_total} submitted)"
    else:
        advisory_rec = "Pending Recommendations"

    workflow_label = (
        f"{proc_row['workflow_name_snapshot']} (v{proc_row['workflow_version_number']})"
        if proc_row and proc_row["workflow_name_snapshot"]
        else "Not Assigned"
    )

    overview = {
        "candidate_id": cid,
        "candidate_name": cand_row["name"],
        "job_title": cand_row["resolved_job_title"] if "resolved_job_title" in cand_row.keys() else "",
        "department": cand_row["department"] if "department" in cand_row.keys() else "",
        "current_hiring_status": current_hiring_status,
        "workflow_id": proc_row["workflow_id"] if proc_row else None,
        "workflow_name": workflow_label,
        "workflow_status": proc_row["status"] if proc_row else "Not Initiated",
        "total_rounds": len(active_rounds),
        "completed_interview_rounds": len(completed_rounds),
        "pending_interview_rounds": len(pending_rounds),
        "pending_round_names": [rd.get("round_name") for rd in pending_rounds if rd.get("round_name")],
        "total_submitted_feedback": submitted_total,
        "pending_feedback": pending_feedback_slots,
        "approval_status": {
            "round_approval_status": elig.get("overall_round_approval_status") or "Pending Approval",
            "final_approval_status": fr_dict.get("approval_status") or "Not Required",
        },
        "overall_recommendation": advisory_rec,
    }

    # Gather observations, recommendations, round-wise trajectories & long-view records strictly from stored feedback
    tech_obs: List[Dict[str, str]] = []
    comm_obs: List[Dict[str, str]] = []
    interviewer_recs: List[Dict[str, Any]] = []
    round_wise_decisions: List[Dict[str, Any]] = []
    long_view_rounds: List[Dict[str, Any]] = []
    round_trajectory: List[Dict[str, Any]] = []
    strength_buckets: Dict[str, Dict[str, Any]] = {}
    decision_by_round_labels: List[Tuple[str, str]] = []

    for rd in interview_history:
        rname = rd.get("round_name") or f"Round {rd.get('sequence_order')}"
        all_fbs = rd.get("feedbacks") or []
        sub_fbs = [f for f in all_fbs if f.get("status") in ("Submitted", "Resubmitted")]
        ov_vals = [float(f["overall_rating"]) for f in sub_fbs if f.get("overall_rating") is not None]
        tech_vals = [float(f["technical_rating"]) for f in sub_fbs if f.get("technical_rating") is not None]
        comm_vals = [float(f["communication_rating"]) for f in sub_fbs if f.get("communication_rating") is not None]
        avg_ov = round(sum(ov_vals) / len(ov_vals), 2) if ov_vals else None
        avg_tech = round(sum(tech_vals) / len(tech_vals), 2) if tech_vals else None
        avg_comm = round(sum(comm_vals) / len(comm_vals), 2) if comm_vals else None

        decs_this_round = [f.get("decision") for f in sub_fbs if f.get("decision")]
        for d_val in set(decs_this_round):
            decision_by_round_labels.append((rname, d_val))

        round_wise_decisions.append(
            {
                "round_id": rd.get("id"),
                "sequence_order": rd.get("sequence_order"),
                "round_name": rname,
                "interview_type": rd.get("interview_type"),
                "status": rd.get("status"),
                "interview_date": rd.get("interview_date") or "",
                "submitted_count": len(sub_fbs),
                "expected_count": len(rd.get("interviewers") or []),
                "avg_overall_rating": avg_ov,
                "decisions": decs_this_round,
                "approval_status": rd.get("approval_status") or "Pending Approval",
                "has_conflicting_decisions": bool(rd.get("has_conflicting_decisions")),
            }
        )
        if avg_ov is not None:
            round_trajectory.append(
                {
                    "round_id": rd.get("id"),
                    "sequence_order": rd.get("sequence_order"),
                    "round_name": rname,
                    "avg_overall_rating": avg_ov,
                    "avg_technical_rating": avg_tech,
                    "avg_communication_rating": avg_comm,
                }
            )

        long_submissions: List[Dict[str, Any]] = []
        for f in sub_fbs:
            iname = f.get("interviewer_name") or "Interviewer"
            if (f.get("technical_observations") or "").strip():
                tech_obs.append({"round_name": rname, "interviewer_name": iname, "text": f["technical_observations"].strip()})
            if (f.get("communication_observations") or "").strip():
                comm_obs.append({"round_name": rname, "interviewer_name": iname, "text": f["communication_observations"].strip()})
            if (f.get("key_strengths") or "").strip():
                s_raw = f["key_strengths"].strip()
                s_key = s_raw.lower()
                sb = strength_buckets.setdefault(s_key, {"text": s_raw, "count": 0, "rounds": [], "interviewers": []})
                sb["count"] += 1
                if rname not in sb["rounds"]:
                    sb["rounds"].append(rname)
                if iname not in sb["interviewers"]:
                    sb["interviewers"].append(iname)
            interviewer_recs.append(
                {
                    "round_id": rd.get("id"),
                    "round_name": rname,
                    "interviewer_name": iname,
                    "decision": f.get("decision") or "",
                    "recommended_next_steps": f.get("recommended_next_steps") or "",
                    "overall_rating": f.get("overall_rating"),
                }
            )
            long_submissions.append(
                {
                    "feedback_id": f.get("id"),
                    "interviewer_user_id": f.get("interviewer_user_id"),
                    "interviewer_name": iname,
                    "interviewer_email": f.get("interviewer_email") or "",
                    "status": f.get("status"),
                    "feedback_mode": f.get("feedback_mode") or "detailed",
                    "submitted_at": f.get("submitted_at"),
                    "resubmitted_at": f.get("resubmitted_at"),
                    "decision": f.get("decision") or "",
                    "recommended_next_steps": f.get("recommended_next_steps") or "",
                    "overall_rating": f.get("overall_rating"),
                    "technical_rating": f.get("technical_rating"),
                    "communication_rating": f.get("communication_rating"),
                    "problem_solving_rating": f.get("problem_solving_rating"),
                    "experience_rating": f.get("experience_rating"),
                    "professionalism_rating": f.get("professionalism_rating"),
                    "calculated_score": f.get("calculated_score"),
                    "meets_passing_score": f.get("meets_passing_score"),
                    "skill_evaluations": f.get("skill_evaluations") or [],
                    "questions_asked": f.get("questions_asked") or "",
                    "candidate_responses": f.get("candidate_responses") or "",
                    "supporting_evidence": f.get("supporting_evidence") or "",
                    "key_strengths": f.get("key_strengths") or "",
                    "areas_of_improvement": f.get("areas_of_improvement") or "",
                    "technical_observations": f.get("technical_observations") or "",
                    "communication_observations": f.get("communication_observations") or "",
                    "experience_observations": f.get("experience_observations") or "",
                    "concerns_risks": f.get("concerns_risks") or "",
                    "additional_comments": f.get("additional_comments") or "",
                    "score_decision_disagreement_reason": f.get("score_decision_disagreement_reason") or "",
                    "approval_status": (f.get("approval_status") or "Pending Approval") if can_view_approvals else None,
                    "revision_count": len(f.get("revisions") or []),
                }
            )

        long_view_rounds.append(
            {
                "round_id": rd.get("id"),
                "sequence_order": rd.get("sequence_order"),
                "round_name": rname,
                "interview_type": rd.get("interview_type"),
                "status": rd.get("status"),
                "interview_date": rd.get("interview_date") or "",
                "start_time": rd.get("start_time") or "",
                "end_time": rd.get("end_time") or "",
                "timezone": rd.get("timezone") or "",
                "approval_status": (rd.get("approval_status") or "Pending Approval") if can_view_approvals else None,
                "has_conflicting_decisions": bool(rd.get("has_conflicting_decisions")),
                "interviewers": rd.get("interviewers") or [],
                "approver_comments": (rd.get("approver_comments") or []) if can_view_approvals else [],
                "approver_comments_restricted": not can_view_approvals,
                "submissions": long_submissions,
                "pending_feedback_count": max(0, len(rd.get("interviewers") or []) - len(long_submissions)) if rd.get("status") != "Cancelled" else 0,
            }
        )

    averages = interview_summary.get("averages") or {}
    if submitted_total == 0:
        perf_summary = (
            f"No official interview feedback has been submitted yet for {cand_row['name']} "
            f"({len(completed_rounds)}/{len(active_rounds)} rounds completed)."
        )
    else:
        rating_seg = f"Average overall rating {averages.get('overall_rating')}/5" if averages.get("overall_rating") is not None else "Qualitative ratings recorded"
        score_seg = f", average weighted score {averages.get('calculated_score')}/100" if averages.get("calculated_score") is not None else ""
        perf_summary = (
            f"{submitted_total} official evaluation(s) submitted across {len(active_rounds)} round(s) "
            f"({len(completed_rounds)} completed). {rating_seg}{score_seg}. {advisory_rec}."
        )

    short_view = {
        "candidate_name": cand_row["name"],
        "job_title": overview["job_title"],
        "assistant_summary_label": "Assistant-Generated Summary (Advisory Only — Not an Interviewer Decision)",
        "overall_performance_summary": perf_summary,
        "key_strengths": interview_summary.get("strengths_across_rounds") or [],
        "key_weaknesses": interview_summary.get("repeated_improvement_areas") or [],
        "technical_assessment": {
            "average_rating": averages.get("technical_rating"),
            "weighted_score_avg": averages.get("calculated_score"),
            "observations": tech_obs,
            "top_skills": [
                sp for sp in (interview_summary.get("skill_performance") or [])
                if sp.get("avg_rating") is not None
            ][:6],
        },
        "communication_assessment": {
            "average_rating": averages.get("communication_rating"),
            "observations": comm_obs,
        },
        "problem_solving_assessment": {
            "average_rating": averages.get("problem_solving_rating"),
            "experience_rating": averages.get("experience_rating"),
            "professionalism_rating": averages.get("professionalism_rating"),
        },
        "interviewer_recommendations": interviewer_recs,
        "round_wise_decisions": round_wise_decisions,
        "approval_status": overview["approval_status"],
        "important_concerns": interview_summary.get("concerns") or [],
        "final_recommendation": {
            "advisory_signal": advisory_rec,
            "human_final_decision": fr_dict.get("current_decision") or "",
            "human_final_status": current_hiring_status,
            "disclaimer": "Summary synthesizes submitted evaluations for convenience. Final hiring decisions require manual human confirmation.",
        },
    }

    # Section 5: Cross-Round Comparison
    consistent_strengths = sorted(
        strength_buckets.values(),
        key=lambda x: (-x["count"], x["text"].lower()),
    )
    repeated_skill_gaps = list(interview_summary.get("repeated_improvement_areas") or [])
    for sp in (interview_summary.get("skill_performance") or []):
        if sp.get("avg_rating") is not None and sp["avg_rating"] <= 2.5:
            repeated_skill_gaps.append(
                {
                    "text": f"Low skill rating on {sp['skill']} ({sp['avg_rating']}/5)",
                    "count": sp.get("evaluation_count", 1),
                    "rounds": [],
                }
            )

    conflicting_obs = list(interview_summary.get("conflicting_assessments") or [])
    distinct_cross_round_decs = {d for _, d in decision_by_round_labels}
    if len(distinct_cross_round_decs) > 1 and not any(c.get("scope") == "cross_round" for c in conflicting_obs):
        conflicting_obs.append(
            {
                "scope": "cross_round",
                "round_name": "Across Multiple Rounds",
                "decisions": sorted(distinct_cross_round_decs),
                "rating_spread": round(
                    max([r["avg_overall_rating"] for r in round_trajectory] or [0])
                    - min([r["avg_overall_rating"] for r in round_trajectory] or [0]),
                    2,
                )
                if len(round_trajectory) >= 2
                else 0.0,
                "details": "; ".join(f"{rn}: {dv}" for rn, dv in decision_by_round_labels),
            }
        )

    if len(round_trajectory) >= 2:
        delta = round(round_trajectory[-1]["avg_overall_rating"] - round_trajectory[0]["avg_overall_rating"], 2)
        if delta >= 0.5:
            trend_label = f"Improved (+{delta}/5 from Round {round_trajectory[0]['sequence_order']} to Round {round_trajectory[-1]['sequence_order']})"
        elif delta <= -0.5:
            trend_label = f"Declined ({delta}/5 from Round {round_trajectory[0]['sequence_order']} to Round {round_trajectory[-1]['sequence_order']})"
        else:
            trend_label = f"Consistent ({'+' if delta >= 0 else ''}{delta}/5 variance across rated rounds)"
    else:
        delta = None
        trend_label = "Insufficient multi-round ratings to compute trajectory"

    further_assessment: List[str] = []
    if overview["pending_round_names"]:
        further_assessment.append(
            f"Pending/incomplete interview rounds: {', '.join(overview['pending_round_names'])}."
        )
    if pending_feedback_slots > 0:
        further_assessment.append(
            f"{pending_feedback_slots} assigned interviewer feedback submission(s) still pending."
        )
    if conflicting_obs:
        further_assessment.append(
            "Conflicting interviewer decisions/ratings require management calibration."
        )
    for cn in (interview_summary.get("concerns") or []):
        further_assessment.append(f"Concern raised in {cn.get('round_name')} ({cn.get('interviewer')}): {cn.get('text')}")
    eval_obj = _safe_json_loads(cand_row["evaluation_json"], {}) if "evaluation_json" in cand_row.keys() else {}
    if eval_obj.get("mainGap") and submitted_total == 0:
        further_assessment.append(f"Unverified resume screening gap: {eval_obj['mainGap']}")

    comparison = {
        "consistent_strengths": consistent_strengths,
        "repeated_skill_gaps": repeated_skill_gaps,
        "conflicting_observations": conflicting_obs,
        "attribution_note": "Differing interviewer opinions are preserved with full attribution and are never treated as errors.",
        "improvement_between_rounds": {
            "trajectory": round_trajectory,
            "delta": delta,
            "trend_summary": trend_label,
        },
        "areas_requiring_further_assessment": further_assessment,
    }

    return {
        "overview": overview,
        "short_view": short_view,
        "long_view": {
            "rounds": long_view_rounds,
            "read_only_note": "Original submitted interviewer feedback is displayed read-only and never modified during view switching or summarization.",
        },
        "comparison": comparison,
    }


def get_candidate_consolidated_feedback(
    candidate_id: int,
    *,
    actor_user_id: str,
    can_review_all: bool = True,
    can_view_approvals: bool = True,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cand_row = conn.execute(
        """
        SELECT c.*,
               COALESCE(jm.job_title, c.job_title_snapshot, j.title, '') AS resolved_job_title,
               COALESCE(jm.department, '') AS department,
               jm.id AS resolved_job_master_id
          FROM candidates c
          LEFT JOIN jobs j ON j.id = c.job_id
          LEFT JOIN job_masters jm ON jm.id = COALESCE(c.job_master_id, j.job_master_id)
         WHERE c.id = ? AND c.user_id IS NOT NULL
        """,
        (candidate_id,),
    ).fetchone()
    if not cand_row:
        conn.close()
        return None

    round_rows = conn.execute(
        f"""
        {_round_detail_select()}
         WHERE cir.candidate_id = ? AND c.user_id IS NOT NULL
         ORDER BY cir.sequence_order ASC, cir.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    round_ids = [int(r["id"]) for r in round_rows]
    inv_map = _fetch_round_interviewers_map(conn, round_ids)

    if not can_review_all:
        assigned_round_ids = {
            rid for rid, ivs in inv_map.items() if any(iv["interviewer_user_id"] == uid for iv in ivs)
        }
        if not assigned_round_ids:
            conn.close()
            raise PermissionError("Access denied: you may only view feedback for candidates assigned to your interviews.")
        round_rows = [r for r in round_rows if int(r["id"]) in assigned_round_ids]
        round_ids = [int(r["id"]) for r in round_rows]

    fb_by_round: Dict[int, List[Dict[str, Any]]] = {}
    ah_by_round: Dict[int, List[Dict[str, Any]]] = {}
    if round_ids:
        ph = ",".join("?" for _ in round_ids)
        fb_rows = conn.execute(
            f"SELECT * FROM interview_feedback WHERE interview_round_id IN ({ph}) ORDER BY id ASC",
            tuple(round_ids),
        ).fetchall()
        fb_ids = [int(f["id"]) for f in fb_rows]
        rev_map: Dict[int, List[Dict[str, Any]]] = {fid: [] for fid in fb_ids}
        if fb_ids:
            p2 = ",".join("?" for _ in fb_ids)
            for rv in conn.execute(
                f"SELECT * FROM interview_feedback_revisions WHERE feedback_id IN ({p2}) ORDER BY id DESC",
                tuple(fb_ids),
            ).fetchall():
                rev_map.setdefault(int(rv["feedback_id"]), []).append(_hydrate_revision_row(rv))
        for f in fb_rows:
            if not can_review_all and f["interviewer_user_id"] != uid:
                continue
            fb_by_round.setdefault(int(f["interview_round_id"]), []).append(
                _hydrate_feedback_row(f, rev_map.get(int(f["id"]), []))
            )
        if can_view_approvals:
            for ah in conn.execute(
                f"SELECT * FROM approval_history WHERE interview_round_id IN ({ph}) ORDER BY id ASC",
                tuple(round_ids),
            ).fetchall():
                ah_by_round.setdefault(int(ah["interview_round_id"]), []).append(dict(ah))

    interview_history: List[Dict[str, Any]] = []
    for rr in round_rows:
        rid = int(rr["id"])
        ivs = inv_map.get(rid, [])
        if not can_review_all:
            ivs = [iv for iv in ivs if iv["interviewer_user_id"] == uid]
        item = _hydrate_round_instance_row(rr, ivs)
        fbs = fb_by_round.get(rid, [])
        submitted_fbs = [f for f in fbs if f["status"] in ("Submitted", "Resubmitted")]
        approver_comments = [
            {
                "approver_name": ah.get("approver_name"),
                "action": ah.get("action"),
                "comment": ah.get("comment") or "",
                "reason": ah.get("reason") or "",
                "created_at": ah.get("created_at"),
            }
            for ah in ah_by_round.get(rid, [])
            if ah.get("comment") or ah.get("reason")
        ]
        interview_history.append(
            {
                "id": rid,
                "sequence_order": item.get("sequence_order"),
                "round_name": item.get("round_name"),
                "interview_type": item.get("interview_type"),
                "status": item.get("status"),
                "interview_date": item.get("interview_date"),
                "start_time": item.get("start_time"),
                "end_time": item.get("end_time"),
                "timezone": item.get("timezone"),
                "approval_status": item.get("approval_status") or "Pending Approval",
                "has_conflicting_decisions": bool(item.get("has_conflicting_decisions")) if can_review_all else False,
                "interviewers": ivs,
                "feedbacks": fbs,
                "submitted_feedback_count": len(submitted_fbs),
                "approver_comments": approver_comments,
            }
        )

    interview_summary = _compute_overall_interview_summary(interview_history)
    sl_row = conn.execute(
        "SELECT id, status FROM shortlists WHERE candidate_id = ? AND is_removed = 0 ORDER BY id DESC LIMIT 1",
        (candidate_id,),
    ).fetchone()
    elig = _evaluate_candidate_final_review_eligibility_tx(conn.cursor(), candidate_id, cand_row["job_id"])
    fr_row = conn.execute(
        "SELECT * FROM final_reviews WHERE candidate_id = ? ORDER BY id DESC LIMIT 1",
        (candidate_id,),
    ).fetchone()
    fr_dict = dict(fr_row) if fr_row else {"id": None, "status": "Ready for Final Review" if elig["eligible"] else "In Progress", "approval_status": "Not Required", "current_decision": ""}

    result = _build_consolidated_candidate_feedback(
        conn,
        cand_row=cand_row,
        sl_row=sl_row,
        elig=elig,
        fr_dict=fr_dict,
        interview_history=interview_history,
        interview_summary=interview_summary,
        can_view_approvals=can_view_approvals,
    )
    conn.close()
    return result


def _fetch_candidate_final_review_bundle(
    conn: sqlite3.Connection,
    candidate_id: int,
    *,
    include_full_history: bool = True,
) -> Optional[Dict[str, Any]]:
    cand_row = conn.execute(
        """
        SELECT c.*,
               COALESCE(jm.job_title, c.job_title_snapshot, j.title, '') AS resolved_job_title,
               COALESCE(jm.department, '') AS department,
               jm.id AS resolved_job_master_id
          FROM candidates c
          LEFT JOIN jobs j ON j.id = c.job_id
          LEFT JOIN job_masters jm ON jm.id = COALESCE(c.job_master_id, j.job_master_id)
         WHERE c.id = ? AND c.user_id IS NOT NULL
        """,
        (candidate_id,),
    ).fetchone()
    if not cand_row:
        return None

    eval_obj = _safe_json_loads(cand_row["evaluation_json"], {})
    sl_row = conn.execute(
        "SELECT id, status, shortlisted_at, shortlisted_by_name, notes FROM shortlists WHERE candidate_id = ? AND is_removed = 0 ORDER BY id DESC LIMIT 1",
        (candidate_id,),
    ).fetchone()

    cur = conn.cursor()
    elig = _evaluate_candidate_final_review_eligibility_tx(cur, candidate_id, cand_row["job_id"])
    fr_row = conn.execute(
        "SELECT * FROM final_reviews WHERE candidate_id = ? AND job_id = ? ORDER BY id DESC LIMIT 1",
        (candidate_id, cand_row["job_id"] or 0),
    ).fetchone()
    if not fr_row:
        fr_row = conn.execute(
            "SELECT * FROM final_reviews WHERE candidate_id = ? ORDER BY id DESC LIMIT 1",
            (candidate_id,),
        ).fetchone()

    round_rows = conn.execute(
        f"""
        {_round_detail_select()}
         WHERE cir.candidate_id = ? AND c.user_id IS NOT NULL
         ORDER BY cir.sequence_order ASC, cir.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    round_ids = [int(r["id"]) for r in round_rows]
    inv_map = _fetch_round_interviewers_map(conn, round_ids)

    fb_by_round: Dict[int, List[Dict[str, Any]]] = {}
    ah_by_round: Dict[int, List[Dict[str, Any]]] = {}
    if round_ids:
        ph = ",".join("?" for _ in round_ids)
        fb_rows = conn.execute(
            f"SELECT * FROM interview_feedback WHERE interview_round_id IN ({ph}) ORDER BY id ASC",
            tuple(round_ids),
        ).fetchall()
        fb_ids = [int(f["id"]) for f in fb_rows]
        rev_map: Dict[int, List[Dict[str, Any]]] = {fid: [] for fid in fb_ids}
        if fb_ids and include_full_history:
            p2 = ",".join("?" for _ in fb_ids)
            for rv in conn.execute(
                f"SELECT * FROM interview_feedback_revisions WHERE feedback_id IN ({p2}) ORDER BY id DESC",
                tuple(fb_ids),
            ).fetchall():
                rev_map.setdefault(int(rv["feedback_id"]), []).append(_hydrate_revision_row(rv))
        for f in fb_rows:
            fb_by_round.setdefault(int(f["interview_round_id"]), []).append(
                _hydrate_feedback_row(f, rev_map.get(int(f["id"]), []))
            )

        if include_full_history:
            for ah in conn.execute(
                f"SELECT * FROM approval_history WHERE interview_round_id IN ({ph}) ORDER BY id ASC",
                tuple(round_ids),
            ).fetchall():
                ah_by_round.setdefault(int(ah["interview_round_id"]), []).append(dict(ah))

    interview_history: List[Dict[str, Any]] = []
    for rr in round_rows:
        rid = int(rr["id"])
        ivs = inv_map.get(rid, [])
        item = _hydrate_round_instance_row(rr, ivs)
        fbs = fb_by_round.get(rid, [])
        submitted_fbs = [f for f in fbs if f["status"] in ("Submitted", "Resubmitted")]
        approver_comments = []
        for ah in ah_by_round.get(rid, []):
            if ah.get("comment") or ah.get("reason"):
                approver_comments.append(
                    {
                        "approver_name": ah.get("approver_name"),
                        "action": ah.get("action"),
                        "comment": ah.get("comment") or "",
                        "reason": ah.get("reason") or "",
                        "created_at": ah.get("created_at"),
                    }
                )
        interview_history.append(
            {
                "id": rid,
                "sequence_order": item.get("sequence_order"),
                "round_name": item.get("round_name"),
                "interview_type": item.get("interview_type"),
                "status": item.get("status"),
                "interview_date": item.get("interview_date"),
                "start_time": item.get("start_time"),
                "end_time": item.get("end_time"),
                "timezone": item.get("timezone"),
                "interview_mode": item.get("interview_mode"),
                "progression_status": item.get("progression_status"),
                "approval_status": item.get("approval_status") or "Pending Approval",
                "has_conflicting_decisions": bool(item.get("has_conflicting_decisions")),
                "interviewers": ivs,
                "feedbacks": fbs,
                "submitted_feedback_count": len(submitted_fbs),
                "approver_comments": approver_comments,
                "approval_history": ah_by_round.get(rid, []),
            }
        )

    interview_summary = _compute_overall_interview_summary(interview_history)

    final_approvals: List[Dict[str, Any]] = []
    decision_versions: List[Dict[str, Any]] = []
    final_history: List[Dict[str, Any]] = []
    review_assignments: List[Dict[str, Any]] = []
    if fr_row:
        fid = int(fr_row["id"])
        final_approvals = [
            dict(a)
            for a in conn.execute(
                "SELECT * FROM final_hiring_approvals WHERE final_review_id = ? AND approval_cycle = ? ORDER BY sequence_order ASC, id ASC",
                (fid, int(fr_row["approval_cycle"] or 0)),
            ).fetchall()
        ]
        review_assignments = [
            dict(ra)
            for ra in conn.execute(
                "SELECT * FROM final_review_assignments WHERE final_review_id = ? ORDER BY sequence_order ASC, id ASC",
                (fid,),
            ).fetchall()
        ]
        if include_full_history:
            decision_versions = [
                dict(dv)
                for dv in conn.execute(
                    "SELECT * FROM final_hiring_decisions WHERE final_review_id = ? ORDER BY version_number DESC, id DESC",
                    (fid,),
                ).fetchall()
            ]
            final_history = [
                dict(h)
                for h in conn.execute(
                    "SELECT * FROM final_hiring_history WHERE final_review_id = ? ORDER BY id DESC",
                    (fid,),
                ).fetchall()
            ]

    cfg = _fetch_final_hiring_config_tx(cur)
    fr_dict = dict(fr_row) if fr_row else {
        "id": None,
        "candidate_id": candidate_id,
        "job_id": cand_row["job_id"],
        "job_master_id": cand_row["resolved_job_master_id"],
        "process_id": elig.get("process_id"),
        "job_title_snapshot": cand_row["resolved_job_title"],
        "department_snapshot": cand_row["department"],
        "status": "Ready for Final Review" if elig["eligible"] else "In Progress",
        "assigned_reviewer_id": None,
        "assigned_reviewer_name": "",
        "management_reviewer_id": None,
        "management_reviewer_name": "",
        "management_review_required": 0,
        "management_review_status": "",
        "management_review_comments": "",
        "recommendation": "",
        "final_review_comments": "",
        "overall_suitability": "",
        "role_specific_suitability": "",
        "experience_suitability": "",
        "skill_suitability": "",
        "communication_suitability": "",
        "collaboration_observations": "",
        "compensation_expectations": "",
        "availability_notice_period": "",
        "additional_considerations": "",
        "rejection_category": "",
        "decision_reason": "",
        "additional_interview_objective": "",
        "approval_status": "Not Required",
        "approval_cycle": 0,
        "current_decision": "",
        "decision_by": None,
        "decision_by_name": "",
        "decision_at": None,
        "hold_reason": "",
        "talent_pool_reason": "",
        "talent_pool_notes": "",
        "version_number": 0,
    }

    req_matches = eval_obj.get("requirementMatches") or []
    skills_list = eval_obj.get("skills") or []
    experience_list = eval_obj.get("experience") or []
    education_obj = eval_obj.get("education")

    consolidated_feedback = _build_consolidated_candidate_feedback(
        conn,
        cand_row=cand_row,
        sl_row=sl_row,
        elig=elig,
        fr_dict=fr_dict,
        interview_history=interview_history,
        interview_summary=interview_summary,
        can_view_approvals=True,
    )

    return {
        "candidate": {
            "id": int(cand_row["id"]),
            "name": cand_row["name"],
            "email": cand_row["email"] or "",
            "phone": cand_row["phone"] or "",
            "filename": cand_row["filename"],
            "application_date": cand_row["uploaded_at"],
            "applied_job_id": cand_row["job_id"],
            "job_master_id": cand_row["resolved_job_master_id"],
            "job_title": cand_row["resolved_job_title"],
            "department": cand_row["department"] or "",
            "experience_years": eval_obj.get("experienceYears"),
            "experience": experience_list,
            "education": education_obj,
            "skills": skills_list,
            "shortlist_status": sl_row["status"] if sl_row else "Not Shortlisted",
            "final_review_status": fr_dict["status"],
        },
        "resume_screening": {
            "fitScore": eval_obj.get("fitScore"),
            "fitBand": eval_obj.get("fitBand"),
            "matchConfidence": eval_obj.get("matchConfidence"),
            "relevant_experience": eval_obj.get("experienceYears"),
            "experience": experience_list,
            "skills": skills_list,
            "requirementMatches": req_matches,
            "topStrength": eval_obj.get("topStrength") or "",
            "mainGap": eval_obj.get("mainGap") or "",
            "summary": eval_obj.get("summary") or "",
            "evaluation_status": cand_row["evaluation_status"],
            "evaluated_at": cand_row["evaluated_at"],
            "note": "Original Resume Screening results are preserved independently from Interview Evaluations and Final Hiring Decisions.",
        },
        "eligibility": elig,
        "interview_history": interview_history,
        "interview_summary": interview_summary,
        "final_review": fr_dict,
        "final_approvals": final_approvals,
        "review_assignments": review_assignments,
        "decision_versions": decision_versions,
        "final_history": final_history,
        "approval_config": cfg,
        "consolidated_feedback": consolidated_feedback,
    }


def list_final_hiring_reviews(
    *,
    actor_user_id: str,
    can_finalize: bool = False,
    can_approve: bool = False,
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    department: Optional[str] = None,
    candidate_id: Optional[int] = None,
    final_review_status: Optional[str] = None,
    interview_completion_status: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    quick_filter: Optional[str] = None,
) -> Dict[str, Any]:
    uid = _require_user_id(actor_user_id)
    conn = get_db_connection()
    cur = conn.cursor()

    proc_rows = conn.execute(
        """
        SELECT cip.candidate_id, cip.job_id,
               c.name AS candidate_name, c.email AS candidate_email, c.uploaded_at,
               COALESCE(jm.job_title, cip.job_title_snapshot, c.job_title_snapshot, '') AS job_title,
               COALESCE(jm.department, '') AS department,
               COALESCE(cip.job_master_id, jm.id) AS resolved_job_master_id
          FROM candidate_interview_processes cip
          JOIN candidates c ON c.id = cip.candidate_id
          LEFT JOIN jobs j ON j.id = cip.job_id
          LEFT JOIN job_masters jm ON jm.id = COALESCE(cip.job_master_id, j.job_master_id)
         WHERE c.user_id IS NOT NULL
         ORDER BY cip.id DESC
        """
    ).fetchall()

    cfg = _fetch_final_hiring_config_tx(cur)
    items: List[Dict[str, Any]] = []
    job_titles = set()
    departments = set()
    candidate_opts: List[Dict[str, Any]] = []

    for pr in proc_rows:
        cid = int(pr["candidate_id"])
        jid = int(pr["job_id"])
        elig = _evaluate_candidate_final_review_eligibility_tx(cur, cid, jid)
        fr_row = conn.execute(
            "SELECT * FROM final_reviews WHERE candidate_id = ? AND job_id = ? ORDER BY id DESC LIMIT 1",
            (cid, jid),
        ).fetchone()

        # Only candidates who meet eligibility rules OR already have a final_reviews record appear
        if not elig["eligible"] and not fr_row:
            continue

        round_rows = conn.execute(
            "SELECT id, status, interview_date FROM candidate_interview_rounds WHERE process_id = ? AND status != 'Cancelled'",
            (elig["process_id"],),
        ).fetchall()
        round_ids = [int(r["id"]) for r in round_rows]
        avg_overall: Optional[float] = None
        avg_score: Optional[float] = None
        decisions_list: List[str] = []
        if round_ids:
            ph = ",".join("?" for _ in round_ids)
            fbs = conn.execute(
                f"SELECT overall_rating, calculated_score, decision FROM interview_feedback WHERE interview_round_id IN ({ph}) AND status IN ('Submitted', 'Resubmitted')",
                tuple(round_ids),
            ).fetchall()
            ov_vals = [float(f["overall_rating"]) for f in fbs if f["overall_rating"] is not None]
            sc_vals = [float(f["calculated_score"]) for f in fbs if f["calculated_score"] is not None]
            if ov_vals:
                avg_overall = round(sum(ov_vals) / len(ov_vals), 2)
            if sc_vals:
                avg_score = round(sum(sc_vals) / len(sc_vals), 1)
            decisions_list = [f["decision"] for f in fbs if f["decision"]]

        fr_status = fr_row["status"] if fr_row else "Ready for Final Review"
        fr_app_status = fr_row["approval_status"] if fr_row else "Not Required"
        fr_id = int(fr_row["id"]) if fr_row else None

        is_my_pending_approval = False
        if fr_row and fr_app_status in ("Pending Approval", "In Review"):
            my_fa = conn.execute(
                """
                SELECT status FROM final_hiring_approvals
                 WHERE final_review_id = ? AND approval_cycle = ? AND approver_user_id = ?
                 LIMIT 1
                """,
                (fr_id, int(fr_row["approval_cycle"] or 0), uid),
            ).fetchone()
            if my_fa and my_fa["status"] == "Pending":
                is_my_pending_approval = True

        item = {
            "final_review_id": fr_id,
            "candidate_id": cid,
            "job_id": jid,
            "job_master_id": pr["resolved_job_master_id"],
            "process_id": elig["process_id"],
            "candidate_name": pr["candidate_name"],
            "candidate_email": pr["candidate_email"] or "",
            "job_title": pr["job_title"],
            "department": pr["department"] or "",
            "total_interview_rounds": elig["total_rounds"],
            "completed_rounds": elig["completed_rounds"],
            "interview_completion_status": "All Rounds Completed" if elig["eligible"] else "Awaiting Additional Round",
            "overall_interview_rating": avg_overall,
            "overall_interview_score": avg_score,
            "interview_decisions": decisions_list,
            "round_approval_status": elig["overall_round_approval_status"],
            "final_approval_status": fr_app_status,
            "last_interview_date": elig["last_interview_date"],
            "final_review_status": fr_status,
            "assigned_reviewer_id": fr_row["assigned_reviewer_id"] if fr_row else None,
            "assigned_reviewer_name": fr_row["assigned_reviewer_name"] if fr_row else "",
            "management_reviewer_name": fr_row["management_reviewer_name"] if fr_row else "",
            "management_review_required": bool(fr_row["management_review_required"]) if fr_row else False,
            "management_review_status": fr_row["management_review_status"] if fr_row else "",
            "recommendation": fr_row["recommendation"] if fr_row else "",
            "current_decision": fr_row["current_decision"] if fr_row else "",
            "decision_by_name": fr_row["decision_by_name"] if fr_row else "",
            "decision_at": fr_row["decision_at"] if fr_row else None,
            "updated_at": fr_row["updated_at"] if fr_row else pr["uploaded_at"],
            "eligible": elig["eligible"],
            "eligibility_reasons": elig["reasons"],
            "is_my_pending_approval": is_my_pending_approval,
        }
        items.append(item)
        if item["job_title"]:
            job_titles.add(item["job_title"])
        if item["department"]:
            departments.add(item["department"])
        candidate_opts.append({"id": cid, "name": item["candidate_name"], "job_title": item["job_title"]})

    conn.close()

    summary = {
        "ready_for_final_review": sum(1 for i in items if i["final_review_status"] == "Ready for Final Review"),
        "under_review": sum(1 for i in items if i["final_review_status"] == "Under Final Review"),
        "pending_final_approval": sum(
            1
            for i in items
            if i["final_review_status"] == "Decision Pending"
            or i["final_approval_status"] in ("Pending Approval", "In Review")
        ),
        "selected": sum(1 for i in items if i["final_review_status"] == "Selected"),
        "rejected": sum(1 for i in items if i["final_review_status"] == "Rejected"),
        "talent_pool": sum(1 for i in items if i["final_review_status"] == "Talent Pool"),
        "on_hold": sum(1 for i in items if i["final_review_status"] == "On Hold"),
    }

    q_low = (q or "").strip().lower()
    jt_low = (job_title or "").strip().lower()
    dept_low = (department or "").strip().lower()
    st_f = (final_review_status or "").strip()
    ic_f = (interview_completion_status or "").strip()
    qf = (quick_filter or "").strip()

    filtered: List[Dict[str, Any]] = []
    for it in items:
        if qf == "pending_final_approval":
            if not (
                it["final_review_status"] == "Decision Pending"
                or it["final_approval_status"] in ("Pending Approval", "In Review")
            ):
                continue
        elif qf and qf != "all" and it["final_review_status"] != qf:
            continue

        if q_low:
            hay = f"{it['candidate_name']} {it['candidate_email']} {it['job_title']} {it['department']}".lower()
            if q_low not in hay:
                continue
        if jt_low and jt_low != "all" and (it["job_title"] or "").lower() != jt_low:
            continue
        if dept_low and dept_low != "all" and (it["department"] or "").lower() != dept_low:
            continue
        if candidate_id and int(it["candidate_id"]) != int(candidate_id):
            continue
        if st_f and st_f.lower() != "all" and it["final_review_status"] != st_f:
            continue
        if ic_f and ic_f.lower() != "all" and it["interview_completion_status"] != ic_f:
            continue
        if start_date and it.get("last_interview_date") and it["last_interview_date"] < start_date:
            continue
        if end_date and it.get("last_interview_date") and it["last_interview_date"] > end_date:
            continue
        filtered.append(it)

    return {
        "reviews": filtered,
        "summary": summary,
        "job_titles": sorted(job_titles),
        "departments": sorted(departments),
        "candidates": sorted(candidate_opts, key=lambda x: x["name"].lower()),
        "approval_config": cfg,
    }


def _ensure_final_review_row_tx(
    cur: sqlite3.Cursor,
    candidate_id: int,
    *,
    actor_user_id: str,
    actor_name: str,
    require_eligible_if_new: bool = True,
) -> tuple[sqlite3.Row, Dict[str, Any]]:
    cand = cur.execute(
        """
        SELECT c.*,
               COALESCE(jm.job_title, c.job_title_snapshot, j.title, '') AS resolved_job_title,
               COALESCE(jm.department, '') AS department,
               COALESCE(c.job_master_id, j.job_master_id) AS resolved_job_master_id
          FROM candidates c
          LEFT JOIN jobs j ON j.id = c.job_id
          LEFT JOIN job_masters jm ON jm.id = COALESCE(c.job_master_id, j.job_master_id)
         WHERE c.id = ? AND c.user_id IS NOT NULL
        """,
        (candidate_id,),
    ).fetchone()
    if not cand:
        raise LookupError(f"Candidate with ID {candidate_id} not found.")
    if not cand["job_id"]:
        raise ValueError("Candidate is not associated with a job record.")

    elig = _evaluate_candidate_final_review_eligibility_tx(cur, candidate_id, int(cand["job_id"]))
    existing = cur.execute(
        "SELECT * FROM final_reviews WHERE candidate_id = ? AND job_id = ?",
        (candidate_id, int(cand["job_id"])),
    ).fetchone()
    if existing:
        return existing, elig

    if require_eligible_if_new and not elig["eligible"]:
        raise FileExistsError(
            "Candidate is not eligible for Final Hiring Review yet: " + "; ".join(elig["reasons"])
        )

    cur.execute(
        """
        INSERT INTO final_reviews (
            candidate_id, job_id, job_master_id, process_id,
            job_title_snapshot, department_snapshot, status,
            created_by, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, 'Ready for Final Review', ?, ?)
        """,
        (
            candidate_id,
            int(cand["job_id"]),
            cand["resolved_job_master_id"],
            int(elig["process_id"]),
            cand["resolved_job_title"],
            cand["department"],
            actor_user_id,
            actor_user_id,
        ),
    )
    fr_id = int(cur.lastrowid)
    created = cur.execute("SELECT * FROM final_reviews WHERE id = ?", (fr_id,)).fetchone()
    _log_final_hiring_history_tx(
        cur,
        final_review_id=fr_id,
        candidate_id=candidate_id,
        job_id=int(cand["job_id"]),
        process_id=int(elig["process_id"]),
        actor_user_id=actor_user_id,
        actor_name=actor_name or actor_user_id,
        action="final_review_created",
        previous_status="",
        new_status="Ready for Final Review",
        details="Final hiring review initialized after all required interview rounds and approvals completed.",
    )
    return created, elig


def get_final_hiring_review_detail(
    candidate_id: int,
    *,
    actor_user_id: str,
) -> Optional[Dict[str, Any]]:
    _require_user_id(actor_user_id)
    conn = get_db_connection()
    bundle = _fetch_candidate_final_review_bundle(conn, candidate_id, include_full_history=True)
    conn.close()
    return bundle


def assign_final_reviewer(
    candidate_id: int,
    *,
    reviewer_user_id: str,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    rev_uid = (reviewer_user_id or "").strip()
    if not rev_uid:
        raise ValueError("reviewer_user_id is required.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        rev_user = cur.execute(
            "SELECT supabase_user_id, full_name, email, is_active FROM app_users WHERE supabase_user_id = ?",
            (rev_uid,),
        ).fetchone()
        if not rev_user or not rev_user["is_active"]:
            raise ValueError("Selected reviewer account is invalid or inactive.")
        rev_name = rev_user["full_name"] or rev_user["email"]

        try:
            fr_row, elig = _ensure_final_review_row_tx(
                cur, candidate_id, actor_user_id=uid, actor_name=actor_name, require_eligible_if_new=True
            )
        except LookupError:
            conn.rollback()
            return None

        cur.execute(
            """
            UPDATE final_reviews
               SET assigned_reviewer_id = ?,
                   assigned_reviewer_name = ?,
                   assigned_by = ?,
                   assigned_at = CURRENT_TIMESTAMP,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (rev_uid, rev_name, uid, uid, fr_row["id"]),
        )
        cur.execute(
            """
            INSERT INTO final_review_assignments (
                final_review_id, candidate_id, assignee_user_id, assignee_name, assignee_email,
                assignment_role, sequence_order, status, assigned_by
            ) VALUES (?, ?, ?, ?, ?, 'reviewer', 1, 'Assigned', ?)
            ON CONFLICT(final_review_id, assignee_user_id, assignment_role) DO UPDATE SET
                assignee_name = excluded.assignee_name,
                status = 'Assigned',
                assigned_by = excluded.assigned_by,
                updated_at = CURRENT_TIMESTAMP
            """,
            (fr_row["id"], candidate_id, rev_uid, rev_name, rev_user["email"], uid),
        )
        _log_final_hiring_history_tx(
            cur,
            final_review_id=int(fr_row["id"]),
            candidate_id=candidate_id,
            job_id=int(fr_row["job_id"]),
            process_id=int(fr_row["process_id"]),
            actor_user_id=uid,
            actor_name=actor_name or uid,
            action="reviewer_assigned",
            previous_status=fr_row["status"],
            new_status=fr_row["status"],
            details=f"Final reviewer assigned: {rev_name}.",
        )
        cand_row = cur.execute("SELECT name FROM candidates WHERE id = ?", (candidate_id,)).fetchone()
        _create_notifications_tx(
            cur,
            event_type="final_reviewer_assigned",
            title=f"Final Review Assigned: {cand_row['name'] if cand_row else candidate_id}",
            message=f"You have been assigned to lead the Final Hiring Review for {cand_row['name'] if cand_row else candidate_id}.",
            candidate_id=candidate_id,
            interview_round_id=None,
            interviewer_user_ids=[rev_uid],
            actor_user_id=uid,
            include_hr=False,
            include_actor=False,
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_final_hiring_review_detail(candidate_id, actor_user_id=uid)


def _extract_writable_review_fields(payload: Dict[str, Any]) -> Dict[str, str]:
    cleaned: Dict[str, str] = {}
    for field in _FINAL_REVIEW_WRITABLE_FIELDS:
        if field in payload and payload[field] is not None:
            cleaned[field] = str(payload[field]).strip()
    return cleaned


def save_final_review_draft(
    candidate_id: int,
    *,
    payload: Dict[str, Any],
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    fields = _extract_writable_review_fields(payload)
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        try:
            fr_row, _elig = _ensure_final_review_row_tx(
                cur, candidate_id, actor_user_id=uid, actor_name=actor_name, require_eligible_if_new=True
            )
        except LookupError:
            conn.rollback()
            return None

        prev_status = fr_row["status"]
        merged = {f: fields.get(f, fr_row[f] or "") for f in _FINAL_REVIEW_WRITABLE_FIELDS}
        add_notes = str(payload.get("additional_notes") or "").strip()
        if add_notes and add_notes not in (merged["additional_considerations"] or ""):
            merged["additional_considerations"] = f"{merged['additional_considerations']}\n{add_notes}".strip() if merged["additional_considerations"] else add_notes
        mgmt_comm = str(payload.get("management_comments") or payload.get("management_review_comments") or "").strip()
        next_status = "Under Final Review" if prev_status == "Ready for Final Review" else prev_status
        cur.execute(
            """
            UPDATE final_reviews
               SET status = ?,
                   final_review_comments = ?,
                   overall_suitability = ?,
                   role_specific_suitability = ?,
                   experience_suitability = ?,
                   skill_suitability = ?,
                   communication_suitability = ?,
                   collaboration_observations = ?,
                   compensation_expectations = ?,
                   availability_notice_period = ?,
                   additional_considerations = ?,
                   management_review_comments = CASE WHEN ? != '' THEN ? ELSE management_review_comments END,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                next_status,
                merged["final_review_comments"],
                merged["overall_suitability"],
                merged["role_specific_suitability"],
                merged["experience_suitability"],
                merged["skill_suitability"],
                merged["communication_suitability"],
                merged["collaboration_observations"],
                merged["compensation_expectations"],
                merged["availability_notice_period"],
                merged["additional_considerations"],
                mgmt_comm,
                mgmt_comm,
                uid,
                fr_row["id"],
            ),
        )
        _log_final_hiring_history_tx(
            cur,
            final_review_id=int(fr_row["id"]),
            candidate_id=candidate_id,
            job_id=int(fr_row["job_id"]),
            process_id=int(fr_row["process_id"]),
            actor_user_id=uid,
            actor_name=actor_name or uid,
            action="draft_saved",
            previous_status=prev_status,
            new_status=next_status,
            comments=merged["final_review_comments"],
            details="Final hiring review evaluation draft saved.",
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_final_hiring_review_detail(candidate_id, actor_user_id=uid)


def submit_final_recommendation(
    candidate_id: int,
    *,
    recommendation: str,
    payload: Dict[str, Any],
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    rec = (recommendation or "").strip()
    if not rec:
        raise ValueError("recommendation is required.")
    fields = _extract_writable_review_fields(payload)
    mgmt_uid = str(payload.get("management_reviewer_user_id") or "").strip()
    if rec == "Request Management Review" and not mgmt_uid:
        raise ValueError("management_reviewer_user_id is required when requesting Management Review.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        try:
            fr_row, _elig = _ensure_final_review_row_tx(
                cur, candidate_id, actor_user_id=uid, actor_name=actor_name, require_eligible_if_new=True
            )
        except LookupError:
            conn.rollback()
            return None

        prev_status = fr_row["status"]
        merged = {f: fields.get(f, fr_row[f] or "") for f in _FINAL_REVIEW_WRITABLE_FIELDS}
        cfg = _fetch_final_hiring_config_tx(cur)
        needs_approval = bool(cfg["approval_required"]) or rec == "Request Management Review"
        new_cycle = int(fr_row["approval_cycle"] or 0)
        new_app_status = fr_row["approval_status"] or "Not Required"
        new_status = "Under Final Review"
        mgmt_name = fr_row["management_reviewer_name"] or ""
        mgmt_status = fr_row["management_review_status"] or ""

        approvers_to_notify: List[str] = []
        if needs_approval:
            new_cycle += 1
            new_app_status = "Pending Approval"
            new_status = "Decision Pending"
            explicit_list = None
            if rec == "Request Management Review":
                mu = cur.execute(
                    "SELECT supabase_user_id, full_name, email, role, permissions_json, is_active FROM app_users WHERE supabase_user_id = ?",
                    (mgmt_uid,),
                ).fetchone()
                if not mu or not mu["is_active"]:
                    raise ValueError("Selected management reviewer is invalid or inactive.")
                eff = resolve_permissions(mu["role"], parse_custom_permissions(mu["permissions_json"]))
                if not ("approve_final_hiring" in eff or "finalize_hiring" in eff or mu["role"] in ("super_admin", "admin")):
                    raise ValueError("Selected user does not have final hiring approval or management permissions.")
                mgmt_name = mu["full_name"] or mu["email"]
                mgmt_status = "Pending"
                explicit_list = [mgmt_uid]

            approvers = _resolve_final_approvers_tx(cur, config=cfg, explicit_user_ids=explicit_list)
            if not approvers:
                raise ValueError("No eligible active final approvers are configured.")
            approvers_to_notify = _queue_final_approvals_tx(
                cur,
                final_review_id=int(fr_row["id"]),
                candidate_id=candidate_id,
                cycle=new_cycle,
                mode=cfg["approval_mode"],
                approvers=approvers,
            )

        cur.execute(
            """
            UPDATE final_reviews
               SET status = ?,
                   recommendation = ?,
                   approval_status = ?,
                   approval_cycle = ?,
                   management_review_required = CASE WHEN ? = 'Request Management Review' THEN 1 ELSE management_review_required END,
                   management_reviewer_id = COALESCE(NULLIF(?, ''), management_reviewer_id),
                   management_reviewer_name = ?,
                   management_review_status = ?,
                   final_review_comments = ?,
                   overall_suitability = ?,
                   role_specific_suitability = ?,
                   experience_suitability = ?,
                   skill_suitability = ?,
                   communication_suitability = ?,
                   collaboration_observations = ?,
                   compensation_expectations = ?,
                   availability_notice_period = ?,
                   additional_considerations = ?,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                new_status,
                rec,
                new_app_status,
                new_cycle,
                rec,
                mgmt_uid,
                mgmt_name,
                mgmt_status,
                merged["final_review_comments"],
                merged["overall_suitability"],
                merged["role_specific_suitability"],
                merged["experience_suitability"],
                merged["skill_suitability"],
                merged["communication_suitability"],
                merged["collaboration_observations"],
                merged["compensation_expectations"],
                merged["availability_notice_period"],
                merged["additional_considerations"],
                uid,
                fr_row["id"],
            ),
        )
        cand_row = cur.execute("SELECT name FROM candidates WHERE id = ?", (candidate_id,)).fetchone()
        cand_name = cand_row["name"] if cand_row else f"Candidate #{candidate_id}"
        _log_final_hiring_history_tx(
            cur,
            final_review_id=int(fr_row["id"]),
            candidate_id=candidate_id,
            job_id=int(fr_row["job_id"]),
            process_id=int(fr_row["process_id"]),
            actor_user_id=uid,
            actor_name=actor_name or uid,
            action="recommendation_submitted",
            previous_status=prev_status,
            new_status=new_status,
            comments=merged["final_review_comments"],
            details=f"Submitted final recommendation '{rec}'.",
        )
        if approvers_to_notify:
            _create_notifications_tx(
                cur,
                event_type="final_approval_pending",
                title=f"Final Approval Required: {cand_name}",
                message=f"{actor_name} submitted '{rec}' for {cand_name}. Please review in Final Hiring Review.",
                candidate_id=candidate_id,
                interview_round_id=None,
                interviewer_user_ids=approvers_to_notify,
                actor_user_id=uid,
                include_hr=False,
                include_actor=False,
            )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_final_hiring_review_detail(candidate_id, actor_user_id=uid)


def process_final_hiring_approval(
    candidate_id: int,
    *,
    action: str,  # 'approve' | 'reject' | 'request_changes'
    comment: str = "",
    actor_user_id: str,
    actor_name: str,
    is_super_admin: bool = False,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    act = (action or "").strip().lower()
    if act not in ("approve", "reject", "request_changes"):
        raise ValueError("Invalid approval action.")
    cleaned_comment = (comment or "").strip()
    if act in ("reject", "request_changes") and not cleaned_comment:
        raise ValueError("A mandatory comment is required when rejecting or requesting additional review.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        fr_row = cur.execute("SELECT * FROM final_reviews WHERE candidate_id = ? ORDER BY id DESC LIMIT 1", (candidate_id,)).fetchone()
        if not fr_row:
            conn.rollback()
            return None
        cycle = int(fr_row["approval_cycle"] or 0)
        q_rows = cur.execute(
            "SELECT * FROM final_hiring_approvals WHERE final_review_id = ? AND approval_cycle = ? ORDER BY sequence_order ASC, id ASC",
            (fr_row["id"], cycle),
        ).fetchall()
        my_entry = next((r for r in q_rows if r["approver_user_id"] == uid), None)
        if not my_entry:
            raise PermissionError("You are not a designated final hiring approver for this candidate.")
        if my_entry["status"] == "Waiting":
            raise FileExistsError("Out-of-order approval blocked: a preceding sequential approver has not approved yet.")
        if my_entry["status"] != "Pending":
            raise FileExistsError(f"Approval step is already '{my_entry['status']}'.")

        prev_status = fr_row["status"]
        cfg = _fetch_final_hiring_config_tx(cur)
        cand_row = cur.execute("SELECT name FROM candidates WHERE id = ?", (candidate_id,)).fetchone()
        cand_name = cand_row["name"] if cand_row else f"Candidate #{candidate_id}"

        if act == "approve":
            cur.execute(
                """
                UPDATE final_hiring_approvals
                   SET status = 'Approved', comment = ?, decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (cleaned_comment, my_entry["id"]),
            )
            updated_q = cur.execute(
                "SELECT * FROM final_hiring_approvals WHERE final_review_id = ? AND approval_cycle = ? ORDER BY sequence_order ASC, id ASC",
                (fr_row["id"], cycle),
            ).fetchall()
            approved_cnt = sum(1 for r in updated_q if r["status"] == "Approved")
            total_cnt = len(updated_q)
            req = cfg["approval_requirement"] or "all"
            quorum_needed = total_cnt if req == "all" else min(max(1, int(cfg["quorum_count"] or 1)), max(1, total_cnt))
            if approved_cnt >= quorum_needed:
                cur.execute(
                    """
                    UPDATE final_reviews
                       SET approval_status = 'Approved',
                           management_review_status = CASE WHEN management_review_required = 1 THEN 'Approved' ELSE management_review_status END,
                           management_review_comments = COALESCE(NULLIF(?, ''), management_review_comments),
                           updated_by = ?,
                           updated_at = CURRENT_TIMESTAMP
                     WHERE id = ?
                    """,
                    (cleaned_comment, uid, fr_row["id"]),
                )
                _log_final_hiring_history_tx(
                    cur,
                    final_review_id=int(fr_row["id"]),
                    candidate_id=candidate_id,
                    job_id=int(fr_row["job_id"]),
                    process_id=int(fr_row["process_id"]),
                    actor_user_id=uid,
                    actor_name=actor_name or uid,
                    action="final_approval_completed",
                    previous_status=prev_status,
                    new_status=fr_row["status"],
                    comments=cleaned_comment,
                    details="All required final hiring approvals completed.",
                )
                _create_notifications_tx(
                    cur,
                    event_type="final_approval_completed",
                    title=f"Final Approval Granted: {cand_name}",
                    message=f"Final recommendation approved for {cand_name}. Ready to record final decision.",
                    candidate_id=candidate_id,
                    interview_round_id=None,
                    interviewer_user_ids=[fr_row["assigned_reviewer_id"]] if fr_row["assigned_reviewer_id"] else [],
                    actor_user_id=uid,
                    include_hr=True,
                    include_actor=False,
                )
            else:
                new_app_st = "In Review"
                if cfg["approval_mode"] == "sequential":
                    next_waiting = next((q for q in updated_q if q["status"] == "Waiting"), None)
                    if next_waiting:
                        cur.execute(
                            "UPDATE final_hiring_approvals SET status = 'Pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            (next_waiting["id"],),
                        )
                        _create_notifications_tx(
                            cur,
                            event_type="final_approval_pending",
                            title=f"Final Approval Pending Your Review: {cand_name}",
                            message=f"Sequential final approval advanced to you for {cand_name}.",
                            candidate_id=candidate_id,
                            interview_round_id=None,
                            interviewer_user_ids=[next_waiting["approver_user_id"]],
                            actor_user_id=uid,
                            include_hr=False,
                            include_actor=False,
                        )
                cur.execute(
                    "UPDATE final_reviews SET approval_status = 'In Review', updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (uid, fr_row["id"]),
                )
                _log_final_hiring_history_tx(
                    cur,
                    final_review_id=int(fr_row["id"]),
                    candidate_id=candidate_id,
                    job_id=int(fr_row["job_id"]),
                    process_id=int(fr_row["process_id"]),
                    actor_user_id=uid,
                    actor_name=actor_name or uid,
                    action="approval_recorded",
                    previous_status=prev_status,
                    new_status="Decision Pending",
                    comments=cleaned_comment,
                    details=f"Approver step approved ({approved_cnt} of {quorum_needed}).",
                )

        elif act == "reject":
            cur.execute(
                """
                UPDATE final_hiring_approvals
                   SET status = 'Rejected',
                       comment = ?,
                       decided_at = CURRENT_TIMESTAMP,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (cleaned_comment, my_entry["id"]),
            )
            cur.execute(
                """
                UPDATE final_reviews
                   SET status = 'Under Final Review',
                       approval_status = 'Rejected',
                       management_review_status = CASE WHEN management_review_required = 1 THEN 'Rejected' ELSE management_review_status END,
                       management_review_comments = ?,
                       updated_by = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (cleaned_comment, uid, fr_row["id"]),
            )
            _log_final_hiring_history_tx(
                cur,
                final_review_id=int(fr_row["id"]),
                candidate_id=candidate_id,
                job_id=int(fr_row["job_id"]),
                process_id=int(fr_row["process_id"]),
                actor_user_id=uid,
                actor_name=actor_name or uid,
                action="final_approval_rejected",
                previous_status=prev_status,
                new_status="Under Final Review",
                comments=cleaned_comment,
                details="Final hiring recommendation rejected by approver; returned to HR review.",
            )
            _create_notifications_tx(
                cur,
                event_type="final_approval_rejected",
                title=f"Final Approval Rejected: {cand_name}",
                message=f"{actor_name} rejected the final recommendation for {cand_name}: {cleaned_comment}",
                candidate_id=candidate_id,
                interview_round_id=None,
                interviewer_user_ids=[fr_row["assigned_reviewer_id"]] if fr_row["assigned_reviewer_id"] else [],
                actor_user_id=uid,
                include_hr=True,
                include_actor=False,
            )

        else:
            # request_changes -> returns to Under Final Review for additional HR review
            cur.execute(
                """
                UPDATE final_reviews
                   SET status = 'Under Final Review',
                       approval_status = 'Not Required',
                       management_review_status = CASE WHEN management_review_required = 1 THEN 'Changes Requested' ELSE management_review_status END,
                       management_review_comments = ?,
                       updated_by = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                (cleaned_comment, uid, fr_row["id"]),
            )
            _log_final_hiring_history_tx(
                cur,
                final_review_id=int(fr_row["id"]),
                candidate_id=candidate_id,
                job_id=int(fr_row["job_id"]),
                process_id=int(fr_row["process_id"]),
                actor_user_id=uid,
                actor_name=actor_name or uid,
                action="additional_review_requested",
                previous_status=prev_status,
                new_status="Under Final Review",
                comments=cleaned_comment,
                details="Approver requested additional review before finalizing.",
            )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_final_hiring_review_detail(candidate_id, actor_user_id=uid)


def record_final_hiring_decision(
    candidate_id: int,
    *,
    decision_type: str,  # 'Select / Hire' | 'Reject' | 'Keep in Talent Pool' | 'On Hold'
    payload: Dict[str, Any],
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    dt = (decision_type or "").strip()
    status_map = {
        "Select / Hire": "Selected",
        "Reject": "Rejected",
        "Keep in Talent Pool": "Talent Pool",
        "On Hold": "On Hold",
    }
    if dt not in status_map:
        raise ValueError(
            "Invalid final decision. Allowed decisions: Select / Hire, Reject, Keep in Talent Pool, On Hold."
        )
    target_status = status_map[dt]

    comment = str(payload.get("comment") or payload.get("final_review_comments") or "").strip()
    reason = str(payload.get("reason") or payload.get("decision_reason") or "").strip()
    rejection_category = str(payload.get("rejection_category") or "").strip()
    talent_pool_notes = str(payload.get("talent_pool_notes") or "").strip()

    if dt == "Select / Hire" and not (comment or reason):
        raise ValueError("A final decision comment is required when marking a candidate as Selected.")
    if dt == "Reject" and not reason:
        raise ValueError("A mandatory rejection reason is required.")
    if dt == "Keep in Talent Pool" and not reason:
        raise ValueError("A mandatory reason is required to move a candidate to the Talent Pool.")
    if dt == "On Hold" and not reason:
        raise ValueError("A mandatory reason is required to place Final Review On Hold.")

    fields = _extract_writable_review_fields(payload)

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        try:
            fr_row, elig = _ensure_final_review_row_tx(
                cur, candidate_id, actor_user_id=uid, actor_name=actor_name, require_eligible_if_new=True
            )
        except LookupError:
            conn.rollback()
            return None

        if not elig["eligible"]:
            raise FileExistsError("Cannot record final decision: " + "; ".join(elig["reasons"]))

        if dt == "Select / Hire" and fr_row["status"] == "Selected":
            raise FileExistsError("Duplicate final selection blocked: candidate is already Selected for this job.")

        dup_sel = cur.execute(
            "SELECT id FROM final_hiring_decisions WHERE candidate_id = ? AND job_id = ? AND is_active = 1 AND decision_type = 'Select / Hire'",
            (candidate_id, int(fr_row["job_id"])),
        ).fetchone()
        if dt == "Select / Hire" and dup_sel:
            raise FileExistsError("Duplicate final selection blocked: an active Select / Hire record already exists.")

        cfg = _fetch_final_hiring_config_tx(cur)
        requires_gate = bool(cfg["approval_required"]) or bool(fr_row["management_review_required"])
        if dt in ("Select / Hire", "Reject") and requires_gate and fr_row["approval_status"] != "Approved":
            raise FileExistsError(
                "Final hiring approval is required and must be completed (Approved) before recording Selected or Rejected."
            )

        prev_status = fr_row["status"]
        is_update = bool(fr_row["current_decision"])
        next_version = int(fr_row["version_number"] or 1) + (1 if is_update else 0)
        merged = {f: fields.get(f, fr_row[f] or "") for f in _FINAL_REVIEW_WRITABLE_FIELDS}
        add_notes = str(payload.get("additional_notes") or "").strip()
        if add_notes and add_notes not in (merged["additional_considerations"] or ""):
            merged["additional_considerations"] = f"{merged['additional_considerations']}\n{add_notes}".strip() if merged["additional_considerations"] else add_notes
        mgmt_comm = str(payload.get("management_comments") or payload.get("management_review_comments") or "").strip()
        effective_comment = comment or merged["final_review_comments"] or mgmt_comm or reason

        cur.execute(
            "UPDATE final_hiring_decisions SET is_active = 0, superseded_at = CURRENT_TIMESTAMP WHERE final_review_id = ? AND is_active = 1",
            (fr_row["id"],),
        )
        cur.execute(
            """
            INSERT INTO final_hiring_decisions (
                final_review_id, candidate_id, job_id, job_master_id,
                version_number, decision_type, status_after,
                rejection_category, decision_reason, decision_comment,
                decision_by, decision_by_name, is_active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                fr_row["id"],
                candidate_id,
                int(fr_row["job_id"]),
                fr_row["job_master_id"],
                next_version,
                dt,
                target_status,
                rejection_category if dt == "Reject" else "",
                reason or effective_comment,
                effective_comment,
                uid,
                actor_name or uid,
            ),
        )

        cur.execute(
            """
            UPDATE final_reviews
               SET status = ?,
                   current_decision = ?,
                   recommendation = ?,
                   rejection_category = ?,
                   decision_reason = ?,
                   hold_reason = ?,
                   talent_pool_reason = ?,
                   talent_pool_notes = ?,
                   talent_pool_added_at = CASE WHEN ? = 'Talent Pool' THEN CURRENT_TIMESTAMP ELSE talent_pool_added_at END,
                   final_review_comments = ?,
                   overall_suitability = ?,
                   role_specific_suitability = ?,
                   experience_suitability = ?,
                   skill_suitability = ?,
                   communication_suitability = ?,
                   collaboration_observations = ?,
                   compensation_expectations = ?,
                   availability_notice_period = ?,
                   additional_considerations = ?,
                   management_review_comments = CASE WHEN ? != '' THEN ? ELSE management_review_comments END,
                   decision_by = ?,
                   decision_by_name = ?,
                   decision_at = CURRENT_TIMESTAMP,
                   version_number = ?,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (
                target_status,
                dt,
                dt,
                rejection_category if dt == "Reject" else fr_row["rejection_category"],
                reason or effective_comment,
                reason if dt == "On Hold" else "",
                reason if dt == "Keep in Talent Pool" else fr_row["talent_pool_reason"],
                talent_pool_notes or (fr_row["talent_pool_notes"] or ""),
                target_status,
                effective_comment,
                merged["overall_suitability"],
                merged["role_specific_suitability"],
                merged["experience_suitability"],
                merged["skill_suitability"],
                merged["communication_suitability"],
                merged["collaboration_observations"],
                merged["compensation_expectations"],
                merged["availability_notice_period"],
                merged["additional_considerations"],
                mgmt_comm,
                mgmt_comm,
                uid,
                actor_name or uid,
                next_version,
                uid,
                fr_row["id"],
            ),
        )

        cand_row = cur.execute("SELECT name FROM candidates WHERE id = ?", (candidate_id,)).fetchone()
        cand_name = cand_row["name"] if cand_row else f"Candidate #{candidate_id}"

        _log_final_hiring_history_tx(
            cur,
            final_review_id=int(fr_row["id"]),
            candidate_id=candidate_id,
            job_id=int(fr_row["job_id"]),
            process_id=int(fr_row["process_id"]),
            actor_user_id=uid,
            actor_name=actor_name or uid,
            action="decision_updated" if is_update else "final_decision_recorded",
            previous_status=prev_status,
            new_status=target_status,
            comments=reason or effective_comment,
            details=f"Recorded final decision '{dt}'" + (f" ({rejection_category})" if rejection_category else "") + ".",
        )

        notif_meta = {
            "Select / Hire": ("candidate_selected", f"Candidate Selected: {cand_name}", f"{cand_name} was marked Selected by {actor_name}."),
            "Reject": ("candidate_rejected", f"Candidate Rejected: {cand_name}", f"{cand_name} final decision recorded as Rejected ({rejection_category or 'Review Complete'})."),
            "Keep in Talent Pool": ("candidate_talent_pool", f"Moved to Talent Pool: {cand_name}", f"{cand_name} was placed in the Talent Pool by {actor_name}."),
            "On Hold": ("final_review_on_hold", f"Final Review On Hold: {cand_name}", f"Final hiring review for {cand_name} was put On Hold. Reason: {reason}"),
        }[dt]
        _create_notifications_tx(
            cur,
            event_type=notif_meta[0],
            title=notif_meta[1],
            message=notif_meta[2],
            candidate_id=candidate_id,
            interview_round_id=None,
            interviewer_user_ids=[],
            actor_user_id=uid,
            include_hr=True,
            include_actor=False,
        )
        email_event_key = {
            "Select / Hire": "final_decision_selected",
            "Reject": "final_decision_rejected",
            "Keep in Talent Pool": "final_decision_talent_pool",
        }.get(dt)
        if email_event_key:
            _safe_trigger_workflow_email_tx(
                cur,
                event_key=email_event_key,
                candidate_id=candidate_id,
                actor_user_id=uid,
                actor_name=actor_name or uid,
                idempotency_key=f"email:final:{fr_row['id']}:v{next_version}:{dt}",
                extra_vars={
                    "decision_reason": reason or effective_comment,
                    "notes": reason or effective_comment,
                },
            )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_final_hiring_review_detail(candidate_id, actor_user_id=uid)


def resume_held_final_review(
    candidate_id: int,
    *,
    reason: str = "",
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    uid = _require_user_id(actor_user_id)
    cleaned = (reason or "").strip()
    if not cleaned:
        raise ValueError("Please provide a reason when resuming a Final Hiring Review.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        fr_row = cur.execute(
            "SELECT * FROM final_reviews WHERE candidate_id = ? ORDER BY id DESC LIMIT 1",
            (candidate_id,),
        ).fetchone()
        if not fr_row:
            conn.rollback()
            return None
        prev_status = fr_row["status"]
        if prev_status not in ("On Hold", "Talent Pool", "Rejected"):
            raise ValueError("Only reviews currently On Hold, Talent Pool, or Rejected can be resumed.")

        resumed_status = (
            "Decision Pending"
            if fr_row["approval_status"] in ("Pending Approval", "In Review")
            else "Under Final Review"
        )
        cur.execute(
            """
            UPDATE final_reviews
               SET status = ?,
                   hold_reason = '',
                   resumed_by = ?,
                   resumed_at = CURRENT_TIMESTAMP,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (resumed_status, uid, uid, fr_row["id"]),
        )
        _log_final_hiring_history_tx(
            cur,
            final_review_id=int(fr_row["id"]),
            candidate_id=candidate_id,
            job_id=int(fr_row["job_id"]),
            process_id=int(fr_row["process_id"]),
            actor_user_id=uid,
            actor_name=actor_name or uid,
            action="review_resumed",
            previous_status=prev_status,
            new_status=resumed_status,
            comments=cleaned,
            details=f"Final review resumed from {prev_status}.",
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_final_hiring_review_detail(candidate_id, actor_user_id=uid)


def request_additional_interview_from_final_review(
    candidate_id: int,
    *,
    reason: str,
    objective: str,
    round_name: str = "Additional Evaluation Round",
    interview_type: str = "Final Management Round",
    duration_minutes: int = 45,
    approval_required: bool = True,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    """Explicit HR-confirmed request for an additional round reusing Part 3 & Part 4 workflows/rounds without auto-scheduling."""
    uid = _require_user_id(actor_user_id)
    cleaned_reason = (reason or "").strip()
    cleaned_obj = (objective or "").strip()
    cleaned_rname = (round_name or "").strip()
    cleaned_type = (interview_type or "Final Management Round").strip()
    if cleaned_type not in WORKFLOW_INTERVIEW_TYPES:
        raise ValueError(
            f"Invalid interview type '{cleaned_type}'. Must be one of: {', '.join(WORKFLOW_INTERVIEW_TYPES)}."
        )
    if not cleaned_reason:
        raise ValueError("A mandatory reason is required when requesting an additional interview.")
    if not cleaned_obj:
        raise ValueError("A proposed interview objective is required.")
    if not cleaned_rname:
        raise ValueError("Round name is required to confirm additional interview creation.")
    if duration_minutes < 5 or duration_minutes > 480:
        raise ValueError("duration_minutes must be between 5 and 480.")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("BEGIN IMMEDIATE")
        try:
            fr_row, elig = _ensure_final_review_row_tx(
                cur, candidate_id, actor_user_id=uid, actor_name=actor_name, require_eligible_if_new=True
            )
        except LookupError:
            conn.rollback()
            return None

        if fr_row["status"] in ("Selected", "Rejected"):
            raise FileExistsError(f"Cannot request additional interview; candidate is already '{fr_row['status']}'.")

        proc = cur.execute(
            "SELECT * FROM candidate_interview_processes WHERE id = ?",
            (fr_row["process_id"],),
        ).fetchone()
        if not proc:
            raise ValueError("Candidate interview process not found.")

        max_wr_seq = cur.execute(
            "SELECT COALESCE(MAX(sequence_order), 0) FROM workflow_rounds WHERE workflow_version_id = ?",
            (proc["workflow_version_id"],),
        ).fetchone()[0]
        max_cir_seq = cur.execute(
            "SELECT COALESCE(MAX(sequence_order), 0) FROM candidate_interview_rounds WHERE process_id = ?",
            (proc["id"],),
        ).fetchone()[0]

        cur.execute(
            """
            INSERT INTO workflow_rounds (
                workflow_id, workflow_version_id, sequence_order,
                round_name, interview_type, description,
                duration_minutes, is_mandatory, approval_required,
                allow_multiple_interviewers, scoring_enabled,
                written_feedback_mandatory, decision_mandatory,
                interviewer_instructions, created_by,
                is_candidate_specific_additional, candidate_process_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 1, 1, 1, 1, ?, ?, 1, ?)
            """,
            (
                proc["workflow_id"],
                proc["workflow_version_id"],
                int(max_wr_seq) + 1,
                cleaned_rname,
                cleaned_type,
                cleaned_reason,
                int(duration_minutes),
                1 if approval_required else 0,
                f"Additional Interview Objective: {cleaned_obj}\nReason: {cleaned_reason}",
                uid,
                proc["id"],
            ),
        )
        new_wr_id = int(cur.lastrowid)

        cur.execute(
            """
            INSERT INTO approval_rules (
                workflow_id, workflow_version_id, workflow_round_id,
                approval_required, approval_mode, approval_requirement, quorum_count,
                approver_roles_json, approver_user_ids_json, created_by
            ) VALUES (?, ?, ?, ?, 'parallel', 'all', 1, ?, '[]', ?)
            """,
            (
                proc["workflow_id"],
                proc["workflow_version_id"],
                new_wr_id,
                1 if approval_required else 0,
                json.dumps(["admin", "super_admin"] if approval_required else []),
                uid,
            ),
        )

        cur.execute(
            """
            INSERT INTO candidate_interview_rounds (
                process_id, candidate_id, job_id, job_master_id,
                workflow_id, workflow_version_id, workflow_round_id,
                sequence_order, round_name, interview_type,
                allow_multiple_interviewers, default_duration_minutes, duration_minutes,
                status, additional_instructions, progression_status,
                created_by, updated_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'Not Assigned', ?, 'Locked', ?, ?)
            """,
            (
                proc["id"],
                candidate_id,
                int(fr_row["job_id"]),
                fr_row["job_master_id"],
                proc["workflow_id"],
                proc["workflow_version_id"],
                new_wr_id,
                int(max_cir_seq) + 1,
                cleaned_rname,
                cleaned_type,
                int(duration_minutes),
                int(duration_minutes),
                f"Additional Interview Objective: {cleaned_obj}",
                uid,
                uid,
            ),
        )
        new_cir_id = int(cur.lastrowid)

        prev_status = fr_row["status"]
        next_ver = int(fr_row["version_number"] or 1) + (1 if fr_row["current_decision"] else 0)
        cur.execute(
            "UPDATE final_hiring_decisions SET is_active = 0, superseded_at = CURRENT_TIMESTAMP WHERE final_review_id = ? AND is_active = 1",
            (fr_row["id"],),
        )
        cur.execute(
            """
            INSERT INTO final_hiring_decisions (
                final_review_id, candidate_id, job_id, job_master_id,
                version_number, decision_type, status_after,
                decision_reason, decision_comment, decision_by, decision_by_name, is_active
            ) VALUES (?, ?, ?, ?, ?, 'Request Additional Interview', 'Decision Pending', ?, ?, ?, ?, 1)
            """,
            (
                fr_row["id"],
                candidate_id,
                int(fr_row["job_id"]),
                fr_row["job_master_id"],
                next_ver,
                cleaned_reason,
                cleaned_obj,
                uid,
                actor_name or uid,
            ),
        )
        cur.execute(
            """
            UPDATE final_reviews
               SET status = 'Decision Pending',
                   recommendation = 'Request Additional Interview',
                   current_decision = 'Request Additional Interview',
                   decision_reason = ?,
                   additional_interview_objective = ?,
                   version_number = ?,
                   updated_by = ?,
                   updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
            """,
            (cleaned_reason, cleaned_obj, next_ver, uid, fr_row["id"]),
        )

        cand_row = cur.execute("SELECT name FROM candidates WHERE id = ?", (candidate_id,)).fetchone()
        cand_name = cand_row["name"] if cand_row else f"Candidate #{candidate_id}"
        _log_final_hiring_history_tx(
            cur,
            final_review_id=int(fr_row["id"]),
            candidate_id=candidate_id,
            job_id=int(fr_row["job_id"]),
            process_id=int(proc["id"]),
            actor_user_id=uid,
            actor_name=actor_name or uid,
            action="additional_interview_requested",
            previous_status=prev_status,
            new_status="Decision Pending",
            comments=cleaned_reason,
            details=f"Added additional round '{cleaned_rname}' (Unassigned) for objective: {cleaned_obj}",
        )
        _create_notifications_tx(
            cur,
            event_type="additional_interview_requested",
            title=f"Additional Interview Requested: {cand_name}",
            message=f"{actor_name} requested additional round '{cleaned_rname}' for {cand_name}. Objective: {cleaned_obj}. Assign & schedule in Interview Assignments.",
            candidate_id=candidate_id,
            interview_round_id=new_cir_id,
            interviewer_user_ids=[],
            actor_user_id=uid,
            include_hr=True,
            include_actor=False,
        )
        _safe_trigger_workflow_email_tx(
            cur,
            event_key="additional_interview_requested",
            candidate_id=candidate_id,
            interview_round_id=new_cir_id,
            actor_user_id=uid,
            actor_name=actor_name or uid,
            idempotency_key=f"email:addl_iv:{new_cir_id}",
            extra_vars={"round_name": cleaned_rname, "notes": cleaned_obj},
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return get_final_hiring_review_detail(candidate_id, actor_user_id=uid)


def compare_final_review_candidates(
    candidate_ids: List[int],
    *,
    actor_user_id: str,
) -> Dict[str, Any]:
    """Compare >= 2 candidates applying for the SAME job using consistent evaluation criteria without auto-ranking."""
    _require_user_id(actor_user_id)
    unique_ids: List[int] = []
    for cid in candidate_ids:
        ic = int(cid)
        if ic not in unique_ids:
            unique_ids.append(ic)
    if len(unique_ids) < 2:
        raise ValueError("Please select at least 2 distinct candidates to compare.")

    conn = get_db_connection()
    bundles: List[Dict[str, Any]] = []
    for cid in unique_ids:
        b = _fetch_candidate_final_review_bundle(conn, cid, include_full_history=False)
        if not b:
            conn.close()
            raise LookupError(f"Candidate with ID {cid} not found.")
        bundles.append(b)
    conn.close()

    # Validate same-job constraint cleanly (prevent comparing unrelated roles)
    job_keys = set()
    for b in bundles:
        c = b["candidate"]
        if c.get("job_master_id"):
            job_keys.add(("jm", int(c["job_master_id"])))
        elif c.get("applied_job_id"):
            job_keys.add(("job", int(c["applied_job_id"])))
        else:
            job_keys.add(("title", (c.get("job_title") or "").strip().lower()))

    if len(job_keys) > 1:
        titles = sorted({b["candidate"].get("job_title") or "Unknown Job" for b in bundles})
        # Allow if all share exact same non-empty normalized job title across separate upload batches
        norm_titles = {(b["candidate"].get("job_title") or "").strip().lower() for b in bundles if (b["candidate"].get("job_title") or "").strip()}
        if len(norm_titles) != 1:
            raise ValueError(
                f"Cannot compare candidates applying for unrelated jobs ({', '.join(titles)}). Select candidates for the same job."
            )

    all_skills = sorted(
        {
            sp["skill"]
            for b in bundles
            for sp in (b["interview_summary"].get("skill_performance") or [])
        }
    )
    all_rounds = sorted(
        {
            (r["sequence_order"] or 0, r["round_name"])
            for b in bundles
            for r in (b["interview_history"] or [])
            if r.get("status") != "Cancelled"
        }
    )

    compared = []
    for b in bundles:
        c = b["candidate"]
        rs = b["resume_screening"]
        ivs = b["interview_summary"]
        fr = b["final_review"]
        skill_map = {sp["skill"]: sp for sp in (ivs.get("skill_performance") or [])}
        round_map = {r["round_name"]: r for r in (b["interview_history"] or []) if r.get("status") != "Cancelled"}

        compared.append(
            {
                "candidate_id": c["id"],
                "candidate_name": c["name"],
                "email": c["email"],
                "application_date": c["application_date"],
                "job_title": c["job_title"],
                "department": c["department"],
                "experience_years": c["experience_years"],
                "experience": c["experience"],
                "education": c["education"],
                "skills": c["skills"],
                "resume_screening": {
                    "fitScore": rs["fitScore"],
                    "fitBand": rs["fitBand"],
                    "matchConfidence": rs["matchConfidence"],
                    "topStrength": rs["topStrength"] or "Not noted",
                    "mainGap": rs["mainGap"] or "None noted",
                },
                "averages": ivs["averages"],
                "skill_breakdown": {
                    sk: (skill_map[sk]["avg_rating"] if sk in skill_map else None)
                    for sk in all_skills
                },
                "round_performance": [
                    {
                        "round_name": rname,
                        "status": round_map[rname]["status"] if rname in round_map else "Not Scheduled",
                        "approval_status": round_map[rname]["approval_status"] if rname in round_map else "Missing",
                        "decisions": [
                            f.get("decision")
                            for f in (round_map[rname].get("feedbacks") or [])
                            if f.get("status") in ("Submitted", "Resubmitted") and f.get("decision")
                        ] if rname in round_map else [],
                        "avg_rating": (
                            round(
                                sum(
                                    float(f["overall_rating"])
                                    for f in (round_map[rname].get("feedbacks") or [])
                                    if f.get("status") in ("Submitted", "Resubmitted") and f.get("overall_rating") is not None
                                )
                                / len(
                                    [
                                        f
                                        for f in (round_map[rname].get("feedbacks") or [])
                                        if f.get("status") in ("Submitted", "Resubmitted") and f.get("overall_rating") is not None
                                    ]
                                ),
                                2,
                            )
                            if rname in round_map
                            and any(
                                f.get("status") in ("Submitted", "Resubmitted") and f.get("overall_rating") is not None
                                for f in (round_map[rname].get("feedbacks") or [])
                            )
                            else None
                        ),
                    }
                    for _, rname in all_rounds
                ],
                "strengths": [s["text"] for s in (ivs.get("strengths_across_rounds") or [])],
                "improvement_areas": [ia["text"] for ia in (ivs.get("repeated_improvement_areas") or [])],
                "concerns": [cn["text"] for cn in (ivs.get("concerns") or [])],
                "has_missing_feedback": ivs["has_missing_feedback"],
                "missing_feedback_rounds": ivs["missing_feedback_rounds"],
                "has_conflicting_assessments": ivs["has_conflicting_assessments"],
                "round_approval_status": b["eligibility"]["overall_round_approval_status"],
                "final_approval_status": fr.get("approval_status") or "Not Required",
                "final_review_status": fr.get("status") or "Ready for Final Review",
                "overall_suitability": fr.get("overall_suitability") or "",
                "final_review_comments": fr.get("final_review_comments") or "",
                "recommendation": fr.get("recommendation") or "",
                "current_decision": fr.get("current_decision") or "",
            }
        )

    return {
        "job_title": bundles[0]["candidate"].get("job_title") or "",
        "department": bundles[0]["candidate"].get("department") or "",
        "skills_criteria": all_skills,
        "round_criteria": [rname for _, rname in all_rounds],
        "candidates": compared,
        "advisory_note": "Side-by-side comparison is for human evaluation using consistent job criteria. Candidates are not automatically ranked or selected.",
    }


def get_final_hiring_history(candidate_id: int) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    rows = conn.execute(
        """
        SELECT fhh.*
          FROM final_hiring_history fhh
          JOIN candidates c ON c.id = fhh.candidate_id
         WHERE fhh.candidate_id = ? AND c.user_id IS NOT NULL
         ORDER BY fhh.id DESC
        """,
        (candidate_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]



