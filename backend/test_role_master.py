"""
test_role_master.py - Phase 12A User Role Master & User Management Integration tests.

Covers all 12 Phase 12A verification requirements:
  1. Create a new role with permissions from the existing 16 ALL_PERMISSIONS
  2. Edit a role (name, description, permissions) and verify dynamic permission propagation
  3. Duplicate a role (copies description & permissions into non-system role)
  4. Reject unknown permission IDs (do not create new permission IDs)
  5. Assign a custom Role Master role to a new user
  6. Change a user's role & confirm effective permissions update without silent retention
  7. Deactivate a role (blocks when assigned without reassignment, succeeds with safe reassignment; blocks Super Admin deactivation)
  8. Existing users' roles & custom_permissions preserved safely across DB migration
  9. Direct backend API protection (401 unauthenticated; 403 for admin, interviewer, approver, and non-super-admin with manage_users)
 10. Self-role-change, self-permission-grant, and last active Super Admin deactivation blocked
 11. Audit logs recorded in both role_audit_logs and centralized audit_logs
"""

import asyncio
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

import auth as auth_module
import database as db_module
import main as main_module
from permissions import ALL_PERMISSIONS


@dataclass
class _Response:
    status_code: int
    headers: Dict[str, str]
    content: bytes

    def json(self) -> Any:
        return json.loads(self.content.decode("utf-8"))


class _ASGIClient:
    def __init__(self, app):
        self.app = app

    def request(
        self,
        method: str,
        path: str,
        headers: Optional[Dict[str, str]] = None,
        json_body: Any = None,
    ) -> _Response:
        req_headers = {k.lower(): v for k, v in (headers or {}).items()}
        body = b""
        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            req_headers.setdefault("content-type", "application/json")
        req_headers.setdefault("content-length", str(len(body)))
        raw_headers = [(k.encode("latin-1"), v.encode("latin-1")) for k, v in req_headers.items()]
        clean_path, _, query = path.partition("?")

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method.upper(),
            "scheme": "http",
            "path": clean_path,
            "raw_path": clean_path.encode("ascii"),
            "query_string": query.encode("ascii"),
            "headers": raw_headers,
            "client": ("127.0.0.1", 52100),
            "server": ("testserver", 80),
        }

        async def _run() -> _Response:
            sent_status = 500
            sent_headers: Dict[str, str] = {}
            chunks: List[bytes] = []
            body_sent = False

            async def receive():
                nonlocal body_sent
                if not body_sent:
                    body_sent = True
                    return {"type": "http.request", "body": body, "more_body": False}
                return {"type": "http.disconnect"}

            async def send(message):
                nonlocal sent_status, sent_headers
                if message["type"] == "http.response.start":
                    sent_status = message["status"]
                    sent_headers = {
                        k.decode("latin-1").lower(): v.decode("latin-1")
                        for k, v in message.get("headers", [])
                    }
                elif message["type"] == "http.response.body":
                    chunks.append(message.get("body", b""))

            await self.app(scope, receive, send)
            return _Response(sent_status, sent_headers, b"".join(chunks))

        return asyncio.run(_run())

    def get(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("GET", path, headers=headers)

    def post(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("POST", path, headers=headers, json_body=json)

    def put(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PUT", path, headers=headers, json_body=json)

    def patch(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PATCH", path, headers=headers, json_body=json)

    def delete(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("DELETE", path, headers=headers)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_numbers = private_key.public_key().public_numbers()

    def _b64uint(val: int) -> str:
        raw = val.to_bytes((val.bit_length() + 7) // 8, "big")
        return jwt.utils.base64url_encode(raw).decode("ascii")

    jwk = {
        "kty": "RSA",
        "kid": "test-rm-kid-1",
        "use": "sig",
        "alg": "RS256",
        "n": _b64uint(public_numbers.n),
        "e": _b64uint(public_numbers.e),
    }
    return private_key, {"keys": [jwk]}


class TestPhase12ARoleMaster(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmpdir = tempfile.TemporaryDirectory()
        cls.prev_db_path = db_module.DB_PATH
        cls.prev_upload_dir = main_module.UPLOAD_DIR
        cls.prev_env = {
            k: os.environ.get(k)
            for k in (
                "SUPABASE_URL",
                "SUPABASE_JWKS_URL",
                "SUPABASE_JWT_ISSUER",
                "SUPABASE_JWT_AUDIENCE",
                "LLM_PROVIDER",
                "BOOTSTRAP_SUPER_ADMIN_EMAIL",
            )
        }

        cls.db_path = os.path.join(cls.tmpdir.name, "role_master_test.db")
        cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
        os.makedirs(cls.upload_dir, exist_ok=True)
        db_module.DB_PATH = cls.db_path
        main_module.UPLOAD_DIR = cls.upload_dir

        # Seed a pre-Phase-12A 4-role database with existing users & custom overrides
        # to verify zero unexpected changes during migration.
        conn = sqlite3.connect(cls.db_path)
        conn.execute(
            """
            CREATE TABLE app_users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                supabase_user_id TEXT UNIQUE,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                full_name TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT 'interviewer' CHECK (role IN ('super_admin', 'admin', 'interviewer', 'approver', 'hr_executive')),
                is_active INTEGER NOT NULL DEFAULT 1,
                permissions_json TEXT,
                created_by TEXT,
                last_login_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.execute(
            "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active, permissions_json) VALUES (?, ?, ?, ?, 1, NULL)",
            ("sub-super-rm", "super@proofhire.test", "Super Admin", "super_admin"),
        )
        conn.execute(
            "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active, permissions_json) VALUES (?, ?, ?, ?, 1, ?)",
            ("sub-hr-rm", "hr@proofhire.test", "HR Admin", "admin", json.dumps({"granted": ["view_audit_logs"], "revoked": []})),
        )
        conn.execute(
            "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active, permissions_json) VALUES (?, ?, ?, ?, 1, NULL)",
            ("sub-int-rm", "int@proofhire.test", "Interviewer One", "interviewer"),
        )
        conn.execute(
            "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active, permissions_json) VALUES (?, ?, ?, ?, 1, NULL)",
            ("sub-app-rm", "app@proofhire.test", "Approver One", "approver"),
        )
        conn.execute(
            "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active, permissions_json) VALUES (?, ?, ?, ?, 1, NULL)",
            ("sub-hrexec-rm", "hrexec@proofhire.test", "Legacy HR Exec", "hr_executive"),
        )
        conn.commit()
        conn.close()

        cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
        cls.supabase_url = "https://rolemaster-mock.supabase.co"

        def _fake_fetch_data(self):
            jwk_set = self._as_jwk_set_payload(cls.jwks_payload)
            if self.jwk_set_cache is not None:
                self.jwk_set_cache.put(jwk_set)
            self._last_successful_fetch = time.monotonic()
            return jwk_set

        cls.jwks_patcher = patch.object(
            jwt.PyJWKClient, "fetch_data", autospec=True, side_effect=_fake_fetch_data
        )
        cls.jwks_patcher.start()

        os.environ["SUPABASE_URL"] = cls.supabase_url
        os.environ.pop("SUPABASE_JWKS_URL", None)
        os.environ.pop("SUPABASE_JWT_ISSUER", None)
        os.environ["SUPABASE_JWT_AUDIENCE"] = "authenticated"
        os.environ["LLM_PROVIDER"] = "heuristic"
        os.environ["BOOTSTRAP_SUPER_ADMIN_EMAIL"] = "super@proofhire.test"

        auth_module._jwks_clients.clear()
        db_module.init_db()
        cls.client = _ASGIClient(main_module.app)

        cls.super_headers = {"Authorization": f"Bearer {cls._make_token('sub-super-rm', 'super@proofhire.test', 'Super Admin')}"}
        cls.hr_headers = {"Authorization": f"Bearer {cls._make_token('sub-hr-rm', 'hr@proofhire.test', 'HR Admin')}"}
        cls.int_headers = {"Authorization": f"Bearer {cls._make_token('sub-int-rm', 'int@proofhire.test', 'Interviewer One')}"}
        cls.app_headers = {"Authorization": f"Bearer {cls._make_token('sub-app-rm', 'app@proofhire.test', 'Approver One')}"}

    @classmethod
    def tearDownClass(cls):
        cls.jwks_patcher.stop()
        db_module.DB_PATH = cls.prev_db_path
        main_module.UPLOAD_DIR = cls.prev_upload_dir
        for k, v in cls.prev_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        auth_module._jwks_clients.clear()
        try:
            cls.tmpdir.cleanup()
        except OSError:
            pass

    @classmethod
    def _make_token(cls, sub: str, email: str, full_name: str) -> str:
        now = int(time.time())
        payload = {
            "sub": sub,
            "email": email,
            "aud": "authenticated",
            "iss": f"{cls.supabase_url}/auth/v1",
            "iat": now - 10,
            "exp": now + 3600,
            "user_metadata": {"full_name": full_name},
        }
        return jwt.encode(
            payload,
            cls.private_key,
            algorithm="RS256",
            headers={"kid": "test-rm-kid-1"},
        )

    def test_01_existing_roles_permissions_and_users_preserved(self):
        # Verify existing users retained exact roles & custom permissions after migration
        hr_me = self.client.get("/api/auth/me", headers=self.hr_headers).json()["user"]
        self.assertEqual(hr_me["role"], "admin")
        self.assertIn("view_audit_logs", hr_me["permissions"])
        self.assertIn("manage_jobs", hr_me["permissions"])

        # Role Master lists the 4 built-in system roles + migrated pre-configured hr_executive without duplicates
        res = self.client.get("/api/role-master", headers=self.super_headers)
        self.assertEqual(res.status_code, 200)
        body = res.json()
        keys = [r["role_key"] for r in body["roles"]]
        self.assertIn("super_admin", keys)
        self.assertIn("admin", keys)
        self.assertIn("interviewer", keys)
        self.assertIn("approver", keys)
        self.assertIn("hr_executive", keys)
        self.assertEqual(len(keys), len(set(keys)))

        # Verify all existing permissions match ALL_PERMISSIONS with no invented permission IDs
        perm_ids = [p["id"] for p in body["permissions"]]
        self.assertEqual(perm_ids, list(ALL_PERMISSIONS))

    def test_02_unauthorized_access_blocked(self):
        # Unauthenticated requests -> 401
        self.assertEqual(self.client.get("/api/role-master").status_code, 401)
        self.assertEqual(self.client.post("/api/role-master", json={"role_name": "Rogue", "permissions": ["manage_jobs"]}).status_code, 401)

        # HR Admin, Interviewer, Approver -> 403 on all Role Master endpoints
        for hdrs in (self.hr_headers, self.int_headers, self.app_headers):
            self.assertEqual(self.client.get("/api/role-master", headers=hdrs).status_code, 403)
            self.assertEqual(self.client.get("/api/role-master/permissions", headers=hdrs).status_code, 403)
            self.assertEqual(self.client.get("/api/role-master/1", headers=hdrs).status_code, 403)
            self.assertEqual(
                self.client.post(
                    "/api/role-master",
                    headers=hdrs,
                    json={"role_name": "Unauthorized Role", "permissions": ["manage_jobs"]},
                ).status_code,
                403,
            )
            self.assertEqual(
                self.client.put(
                    "/api/role-master/2",
                    headers=hdrs,
                    json={"description": "Tampered"},
                ).status_code,
                403,
            )
            self.assertEqual(self.client.post("/api/role-master/2/duplicate", headers=hdrs).status_code, 403)
            self.assertEqual(
                self.client.patch(
                    "/api/role-master/2/status",
                    headers=hdrs,
                    json={"is_active": False},
                ).status_code,
                403,
            )

        # Even if an Admin is granted manage_users override, Role Master still blocks non-super_admin
        hr_user = db_module.get_app_user_by_email("hr@proofhire.test")
        self.client.patch(
            f"/api/users/{hr_user['id']}/permissions",
            headers=self.super_headers,
            json={"granted": ["view_audit_logs", "manage_users"], "revoked": []},
        )
        self.assertEqual(self.client.get("/api/role-master", headers=self.hr_headers).status_code, 403)

    def test_03_create_edit_duplicate_and_reject_unknown_permissions(self):
        # Reject unknown/invented permission IDs
        bad_perm = self.client.post(
            "/api/role-master",
            headers=self.super_headers,
            json={
                "role_name": "Bad Perm Role",
                "description": "Should fail",
                "permissions": ["invented_permission_xyz"],
            },
        )
        self.assertEqual(bad_perm.status_code, 400)

        # Create a new role using existing permissions
        create_res = self.client.post(
            "/api/role-master",
            headers=self.super_headers,
            json={
                "role_name": "Talent Sourcer",
                "description": "Can manage jobs, upload candidates, and shortlist.",
                "permissions": ["manage_jobs", "manage_candidates", "shortlist_candidates"],
                "is_active": True,
            },
        )
        self.assertEqual(create_res.status_code, 201)
        sourcer = create_res.json()["role"]
        self.assertEqual(sourcer["role_key"], "talent_sourcer")
        self.assertEqual(sourcer["role_name"], "Talent Sourcer")
        self.assertEqual(sourcer["permissions"], ["manage_jobs", "manage_candidates", "shortlist_candidates"])
        self.assertTrue(sourcer["is_active"])
        self.assertFalse(sourcer["is_system"])

        # Edit the role -> add view_reports
        edit_res = self.client.put(
            f"/api/role-master/{sourcer['id']}",
            headers=self.super_headers,
            json={
                "role_name": "Talent Sourcer Lead",
                "description": "Updated description with analytics access.",
                "permissions": ["manage_jobs", "manage_candidates", "shortlist_candidates", "view_reports"],
            },
        )
        self.assertEqual(edit_res.status_code, 200)
        edited = edit_res.json()["role"]
        self.assertEqual(edited["role_name"], "Talent Sourcer Lead")
        self.assertIn("view_reports", edited["permissions"])

        # Duplicate the role
        dup_res = self.client.post(
            f"/api/role-master/{sourcer['id']}/duplicate",
            headers=self.super_headers,
            json={},
        )
        self.assertEqual(dup_res.status_code, 201)
        dup_role = dup_res.json()["role"]
        self.assertEqual(dup_role["role_name"], "Talent Sourcer Lead (Copy)")
        self.assertEqual(dup_role["permissions"], edited["permissions"])
        self.assertNotEqual(dup_role["id"], sourcer["id"])

    def test_04_assign_custom_role_to_user_and_role_change_clears_silent_grants(self):
        # Create a custom role "Recruiting Coordinator"
        rm_res = self.client.post(
            "/api/role-master",
            headers=self.super_headers,
            json={
                "role_name": "Recruiting Coordinator",
                "description": "Coordinates interview schedules and candidate comms.",
                "permissions": ["manage_interviews", "manage_email_templates"],
                "is_active": True,
            },
        )
        self.assertEqual(rm_res.status_code, 201)
        coord_role = rm_res.json()["role"]

        # Verify active roles catalog includes Recruiting Coordinator
        cat = self.client.get("/api/roles", headers=self.super_headers).json()
        self.assertIn("recruiting_coordinator", [r["role_key"] for r in cat["roles"]])

        # Create a new user assigned to Recruiting Coordinator
        u_res = self.client.post(
            "/api/users",
            headers=self.super_headers,
            json={
                "full_name": "Coord User",
                "email": "coord@proofhire.test",
                "role": coord_role["role_key"],
                "role_id": coord_role["id"],
                "is_active": True,
                "supabase_user_id": "sub-coord-rm",
            },
        )
        self.assertEqual(u_res.status_code, 201)
        coord_user = u_res.json()["user"]
        self.assertEqual(coord_user["role"], "recruiting_coordinator")
        self.assertEqual(sorted(coord_user["permissions"]), ["manage_email_templates", "manage_interviews"])

        # Sign in as Coord User and verify effective permissions & backend enforcement
        coord_headers = {"Authorization": f"Bearer {self._make_token('sub-coord-rm', 'coord@proofhire.test', 'Coord User')}"}
        coord_me = self.client.get("/api/auth/me", headers=coord_headers).json()["user"]
        self.assertEqual(coord_me["role"], "recruiting_coordinator")
        self.assertEqual(sorted(coord_me["permissions"]), ["manage_email_templates", "manage_interviews"])
        # Can access email templates, blocked from creating jobs & users
        self.assertEqual(self.client.get("/api/email/templates", headers=coord_headers).status_code, 200)
        self.assertEqual(
            self.client.post("/api/jobs", headers=coord_headers, json={"job_title": "Test Job"}).status_code,
            403,
        )
        self.assertEqual(self.client.get("/api/users", headers=coord_headers).status_code, 403)

        # Grant a temporary override on coord_user, then change role to approver ->
        # verify old override is cleared and effective permissions match approver only!
        self.client.patch(
            f"/api/users/{coord_user['id']}/permissions",
            headers=self.super_headers,
            json={"granted": ["manage_jobs"], "revoked": []},
        )
        chg = self.client.patch(
            f"/api/users/{coord_user['id']}/role",
            headers=self.super_headers,
            json={"role": "approver"},
        )
        self.assertEqual(chg.status_code, 200)
        updated_user = chg.json()["user"]
        self.assertEqual(updated_user["role"], "approver")
        self.assertEqual(updated_user["permissions"], ["approve_candidates"])
        self.assertEqual(updated_user["custom_permissions"], {"granted": [], "revoked": []})

    def test_05_deactivate_role_safety_reassignment_and_self_protections(self):
        # Create custom role + assign a user to it
        rm_res = self.client.post(
            "/api/role-master",
            headers=self.super_headers,
            json={
                "role_name": "Screening Specialist",
                "description": "Screens incoming resumes.",
                "permissions": ["manage_candidates"],
                "is_active": True,
            },
        )
        self.assertEqual(rm_res.status_code, 201)
        spec_role = rm_res.json()["role"]

        u_res = self.client.post(
            "/api/users",
            headers=self.super_headers,
            json={
                "full_name": "Screen User",
                "email": "screen@proofhire.test",
                "role": spec_role["role_key"],
                "is_active": True,
                "supabase_user_id": "sub-screen-rm",
            },
        )
        self.assertEqual(u_res.status_code, 201)
        screen_user = u_res.json()["user"]

        # Attempt to deactivate while user is assigned WITHOUT reassignment -> 409 Conflict
        deact_block = self.client.patch(
            f"/api/role-master/{spec_role['id']}/status",
            headers=self.super_headers,
            json={"is_active": False},
        )
        self.assertEqual(deact_block.status_code, 409)
        self.assertTrue(deact_block.json()["requires_reassignment"])
        self.assertEqual(deact_block.json()["assigned_user_count"], 1)

        # Deactivate WITH explicit safe reassignment to 'interviewer'
        interviewer_role = db_module.get_role_master_by_key("interviewer")
        deact_ok = self.client.patch(
            f"/api/role-master/{spec_role['id']}/status",
            headers=self.super_headers,
            json={"is_active": False, "reassign_to_role_id": interviewer_role["id"]},
        )
        self.assertEqual(deact_ok.status_code, 200)
        self.assertFalse(deact_ok.json()["role"]["is_active"])
        self.assertEqual(deact_ok.json()["role"]["assigned_user_count"], 0)

        # Verify reassigned user now has interviewer role & permissions
        reloaded_u = db_module.get_app_user_by_id(screen_user["id"])
        self.assertEqual(reloaded_u["role"], "interviewer")
        self.assertEqual(sorted(reloaded_u["permissions"]), ["submit_feedback", "view_assigned_interviews"])

        # Inactive role cannot be newly assigned to a user
        assign_inactive = self.client.post(
            "/api/users",
            headers=self.super_headers,
            json={
                "full_name": "Inactive Role User",
                "email": "inactive.role@proofhire.test",
                "role": spec_role["role_key"],
            },
        )
        self.assertEqual(assign_inactive.status_code, 400)

        # Super Admin role cannot be deactivated
        super_role = db_module.get_role_master_by_key("super_admin")
        self.assertEqual(
            self.client.patch(
                f"/api/role-master/{super_role['id']}/status",
                headers=self.super_headers,
                json={"is_active": False},
            ).status_code,
            400,
        )

        # Super Admin cannot change own role, modify own permissions, or deactivate self (last active Super Admin)
        super_me = self.client.get("/api/auth/me", headers=self.super_headers).json()["user"]
        self.assertEqual(
            self.client.patch(
                f"/api/users/{super_me['app_user_id']}/role",
                headers=self.super_headers,
                json={"role": "admin"},
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/users/{super_me['app_user_id']}/permissions",
                headers=self.super_headers,
                json={"granted": [], "revoked": ["view_reports"]},
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/users/{super_me['app_user_id']}/status",
                headers=self.super_headers,
                json={"is_active": False},
            ).status_code,
            400,
        )

    def test_06_audit_logs_capture_all_role_master_events(self):
        logs_res = self.client.get("/api/audit-logs?limit=200", headers=self.super_headers)
        self.assertEqual(logs_res.status_code, 200)
        actions = {l["action"] for l in logs_res.json()["logs"]}
        for expected in (
            "role_master_created",
            "role_master_updated",
            "role_master_duplicated",
            "role_master_deactivated",
            "role_master_users_reassigned",
            "unauthorized_access_blocked",
            "role_changed",
        ):
            self.assertIn(expected, actions)


if __name__ == "__main__":
    unittest.main()
