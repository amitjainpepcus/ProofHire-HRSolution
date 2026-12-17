"""
test_rbac.py - Comprehensive Phase 4 RBAC tests for ProofHire.

Covers all three roles (super_admin, admin, interviewer):
  - Super Admin user management, role assignment, permissions, activation/deactivation, audit logs
  - Admin / HR recruitment access & blocked from User Management / self-promotion
  - Interviewer scoped access to assigned candidates only & blocked from unrelated candidates/jobs/upload/admin
  - Deactivated user enforcement & dynamic role-change propagation
  - Safe migration & least-privilege default for existing/new users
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
import pymupdf as fitz
from cryptography.hazmat.primitives.asymmetric import rsa

import auth as auth_module
import database as db_module
import main as main_module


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
        data: Optional[Dict[str, str]] = None,
        files: Optional[List[Tuple[str, Tuple[str, bytes, str]]]] = None,
    ) -> _Response:
        req_headers = {k.lower(): v for k, v in (headers or {}).items()}
        body = b""

        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            req_headers.setdefault("content-type", "application/json")
        elif data is not None or files is not None:
            boundary = "----ProofHireRbacBoundary7MA4"
            buf = bytearray()
            for key, val in (data or {}).items():
                buf.extend(f"--{boundary}\r\n".encode())
                buf.extend(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode())
                buf.extend(str(val).encode("utf-8"))
                buf.extend(b"\r\n")
            for field_name, (filename, file_bytes, content_type) in (files or []):
                buf.extend(f"--{boundary}\r\n".encode())
                buf.extend(
                    f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'.encode()
                )
                buf.extend(f"Content-Type: {content_type}\r\n\r\n".encode())
                buf.extend(file_bytes)
                buf.extend(b"\r\n")
            buf.extend(f"--{boundary}--\r\n".encode())
            body = bytes(buf)
            req_headers["content-type"] = f"multipart/form-data; boundary={boundary}"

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
            "client": ("127.0.0.1", 12345),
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
            return _Response(status_code=sent_status, headers=sent_headers, content=b"".join(chunks))

        return asyncio.run(_run())

    def get(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("GET", path, headers=headers)

    def post(
        self,
        path: str,
        headers: Optional[Dict[str, str]] = None,
        json: Any = None,
        data: Optional[Dict[str, str]] = None,
        files: Optional[List[Tuple[str, Tuple[str, bytes, str]]]] = None,
    ) -> _Response:
        return self.request("POST", path, headers=headers, json_body=json, data=data, files=files)

    def put(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PUT", path, headers=headers, json_body=json)

    def patch(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PATCH", path, headers=headers, json_body=json)

    def delete(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("DELETE", path, headers=headers)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "rbac-test-kid"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, {"keys": [public_jwk]}


class TestProofHireRBAC(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmpdir = tempfile.TemporaryDirectory()
        cls.orig_db_path = db_module.DB_PATH
        cls.orig_upload_dir = main_module.UPLOAD_DIR
        cls.orig_env = {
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

        cls.db_path = os.path.join(cls.tmpdir.name, "rbac_test.db")
        cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
        os.makedirs(cls.upload_dir, exist_ok=True)
        db_module.DB_PATH = cls.db_path
        main_module.UPLOAD_DIR = cls.upload_dir

        cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
        cls.supabase_url = "https://rbac-mock.supabase.co"

        def _fake_fetch_data(self):
            jwk_set = self._as_jwk_set_payload(cls.jwks_payload)
            if self.jwk_set_cache is not None:
                self.jwk_set_cache.put(jwk_set)
            self._last_successful_fetch = time.monotonic()
            return jwk_set

        cls.jwks_patcher = patch.object(jwt.PyJWKClient, "fetch_data", autospec=True, side_effect=_fake_fetch_data)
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

    @classmethod
    def tearDownClass(cls):
        cls.jwks_patcher.stop()
        db_module.DB_PATH = cls.orig_db_path
        main_module.UPLOAD_DIR = cls.orig_upload_dir
        for k, v in cls.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        cls.tmpdir.cleanup()

    def _token(self, sub: str, email: str, full_name: str = "") -> str:
        now = int(time.time())
        payload = {
            "sub": sub,
            "email": email,
            "role": "authenticated",
            "aud": "authenticated",
            "iss": f"{self.supabase_url}/auth/v1",
            "iat": now - 10,
            "exp": now + 3600,
            "user_metadata": {"full_name": full_name} if full_name else {},
        }
        return jwt.encode(payload, self.private_key, algorithm="RS256", headers={"kid": "rbac-test-kid"})

    def _pdf(self, text: str) -> bytes:
        doc = fitz.open()
        page = doc.new_page()
        page.insert_textbox(fitz.Rect(50, 50, 550, 750), text, fontsize=11)
        data = doc.tobytes()
        doc.close()
        return data

    def test_01_bootstrap_and_default_least_privilege(self):
        # Super Admin bootstrapped via BOOTSTRAP_SUPER_ADMIN_EMAIL
        super_headers = {"Authorization": f"Bearer {self._token('sub-super-1', 'super@proofhire.test', 'Root Admin')}"}
        me_super = self.client.get("/api/auth/me", headers=super_headers)
        self.assertEqual(me_super.status_code, 200)
        self.assertEqual(me_super.json()["user"]["role"], "super_admin")
        self.assertIn("manage_users", me_super.json()["user"]["permissions"])

        # Self-registered normal user defaults to 'interviewer', never super_admin
        int_headers = {"Authorization": f"Bearer {self._token('sub-int-1', 'int1@proofhire.test', 'Interviewer One')}"}
        me_int = self.client.get("/api/auth/me", headers=int_headers)
        self.assertEqual(me_int.status_code, 200)
        self.assertEqual(me_int.json()["user"]["role"], "interviewer")
        self.assertNotIn("manage_users", me_int.json()["user"]["permissions"])
        self.assertNotIn("manage_candidates", me_int.json()["user"]["permissions"])

    def test_02_super_admin_user_management_and_audit_logs(self):
        super_headers = {"Authorization": f"Bearer {self._token('sub-super-1', 'super@proofhire.test', 'Root Admin')}"}

        # Create Admin / HR user via Add User (pre-provisioned by email)
        create_admin = self.client.post(
            "/api/users",
            headers=super_headers,
            json={"full_name": "HR Lead", "email": "hr@proofhire.test", "role": "admin", "is_active": True},
        )
        self.assertEqual(create_admin.status_code, 201)
        admin_app_id = create_admin.json()["user"]["id"]
        self.assertEqual(create_admin.json()["user"]["role"], "admin")

        # Create second Interviewer user
        create_int2 = self.client.post(
            "/api/users",
            headers=super_headers,
            json={"full_name": "Interviewer Two", "email": "int2@proofhire.test", "role": "interviewer"},
        )
        self.assertEqual(create_int2.status_code, 201)
        int2_app_id = create_int2.json()["user"]["id"]

        # Super Admin can list users and view roles/audit logs
        users_res = self.client.get("/api/users", headers=super_headers)
        self.assertEqual(users_res.status_code, 200)
        self.assertGreaterEqual(users_res.json()["count"], 3)
        self.assertEqual(self.client.get("/api/roles", headers=super_headers).status_code, 200)

        # Super Admin cannot deactivate or demote themselves
        super_app_id = self.client.get("/api/auth/me", headers=super_headers).json()["user"]["app_user_id"]
        self.assertEqual(
            self.client.patch(
                f"/api/users/{super_app_id}/status",
                headers=super_headers,
                json={"is_active": False},
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/users/{super_app_id}/role",
                headers=super_headers,
                json={"role": "admin"},
            ).status_code,
            400,
        )

        # Deactivate int2, verify immediate 403 on API access, then reactivate
        self.assertEqual(
            self.client.patch(
                f"/api/users/{int2_app_id}/status",
                headers=super_headers,
                json={"is_active": False},
            ).status_code,
            200,
        )
        int2_headers = {"Authorization": f"Bearer {self._token('sub-int-2', 'int2@proofhire.test', 'Interviewer Two')}"}
        self.assertEqual(self.client.get("/api/auth/me", headers=int2_headers).status_code, 403)
        self.assertEqual(
            self.client.patch(
                f"/api/users/{int2_app_id}/status",
                headers=super_headers,
                json={"is_active": True},
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=int2_headers).status_code, 200)

        # Audit logs recorded creation & status changes
        logs = self.client.get("/api/audit-logs", headers=super_headers).json()["logs"]
        actions = {l["action"] for l in logs}
        self.assertIn("user_created", actions)
        self.assertIn("status_changed", actions)

        # Role change takes effect immediately on subsequent request
        self.assertEqual(
            self.client.patch(
                f"/api/users/{int2_app_id}/role",
                headers=super_headers,
                json={"role": "admin"},
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=int2_headers).json()["user"]["role"], "admin")
        # Revert back to interviewer
        self.assertEqual(
            self.client.patch(
                f"/api/users/{int2_app_id}/role",
                headers=super_headers,
                json={"role": "interviewer"},
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=int2_headers).json()["user"]["role"], "interviewer")
        self.assertIsNotNone(admin_app_id)

    def test_03_admin_recruitment_allowed_and_user_admin_blocked(self):
        hr_headers = {"Authorization": f"Bearer {self._token('sub-hr-1', 'hr@proofhire.test', 'HR Lead')}"}
        me = self.client.get("/api/auth/me", headers=hr_headers).json()["user"]
        self.assertEqual(me["role"], "admin")

        # Admin CANNOT access User Management or promote themselves to Super Admin
        self.assertEqual(self.client.get("/api/users", headers=hr_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/audit-logs", headers=hr_headers).status_code, 403)
        self.assertEqual(
            self.client.post(
                "/api/users",
                headers=hr_headers,
                json={"full_name": "Rogue", "email": "rogue@test.com", "role": "super_admin"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/users/{me['app_user_id']}/role",
                headers=hr_headers,
                json={"role": "super_admin"},
            ).status_code,
            403,
        )

        # Admin CAN manage Job Master & screen resumes
        jm = self.client.post(
            "/api/jobs",
            headers=hr_headers,
            json={"job_title": "Platform Engineer", "required_skills": ["Python", "Docker"]},
        )
        self.assertEqual(jm.status_code, 201)
        jm_id = jm.json()["job"]["id"]

        pdf_a = self._pdf("Alice Candidate\nalice@example.com\n6 years Python, Docker, React, PostgreSQL")
        pdf_b = self._pdf("Bob Candidate\nbob@example.com\n4 years Java, Spring Boot")
        up = self.client.post(
            "/api/resumes/upload",
            headers=hr_headers,
            data={
                "job_title": "Platform Engineer",
                "job_description": "Need Python, Docker, PostgreSQL experience.",
                "job_master_id": str(jm_id),
            },
            files=[
                ("files", ("alice.pdf", pdf_a, "application/pdf")),
                ("files", ("bob.pdf", pdf_b, "application/pdf")),
            ],
        )
        self.assertEqual(up.status_code, 201)
        self.assertEqual(up.json()["uploaded_count"], 2)

    def test_04_interviewer_scoped_to_assigned_candidates_only(self):
        hr_headers = {"Authorization": f"Bearer {self._token('sub-hr-1', 'hr@proofhire.test', 'HR Lead')}"}
        int1_headers = {"Authorization": f"Bearer {self._token('sub-int-1', 'int1@proofhire.test', 'Interviewer One')}"}

        cands = self.client.get("/api/candidates", headers=hr_headers).json()["candidates"]
        self.assertGreaterEqual(len(cands), 2)
        assigned_id = cands[0]["id"]
        unassigned_id = cands[1]["id"]

        # Assign only candidate[0] to Interviewer One
        assign_res = self.client.post(
            f"/api/candidates/{assigned_id}/assignments",
            headers=hr_headers,
            json={"interviewer_user_id": "sub-int-1", "notes": "Round 1 technical"},
        )
        self.assertEqual(assign_res.status_code, 201)

        # Interviewer sees ONLY assigned candidate in list
        int_list = self.client.get("/api/candidates", headers=int1_headers)
        self.assertEqual(int_list.status_code, 200)
        ids = [c["id"] for c in int_list.json()["candidates"]]
        self.assertEqual(ids, [assigned_id])

        # Interviewer CAN view assigned candidate profile, resume text, and download
        self.assertEqual(self.client.get(f"/api/candidates/{assigned_id}", headers=int1_headers).status_code, 200)
        self.assertEqual(self.client.get(f"/api/candidates/{assigned_id}/resume", headers=int1_headers).status_code, 200)
        self.assertEqual(self.client.get(f"/api/candidates/{assigned_id}/download", headers=int1_headers).status_code, 200)

        # Interviewer CANNOT view unrelated candidate (403 Forbidden)
        self.assertEqual(self.client.get(f"/api/candidates/{unassigned_id}", headers=int1_headers).status_code, 403)
        self.assertEqual(self.client.get(f"/api/candidates/{unassigned_id}/resume", headers=int1_headers).status_code, 403)
        self.assertEqual(self.client.get(f"/api/candidates/{unassigned_id}/download", headers=int1_headers).status_code, 403)

        # Interviewer CANNOT access Job Master, upload, evaluate, delete, or User Management
        self.assertEqual(self.client.get("/api/jobs", headers=int1_headers).status_code, 403)
        self.assertEqual(
            self.client.post("/api/jobs", headers=int1_headers, json={"job_title": "Hack"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(f"/api/candidates/{assigned_id}/evaluate", headers=int1_headers).status_code,
            403,
        )
        self.assertEqual(self.client.delete(f"/api/candidates/{assigned_id}", headers=int1_headers).status_code, 403)
        self.assertEqual(self.client.delete("/api/candidates", headers=int1_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/users", headers=int1_headers).status_code, 403)

        # Unauthenticated requests rejected with 401
        self.assertEqual(self.client.get("/api/candidates").status_code, 401)
        self.assertEqual(self.client.get("/api/users").status_code, 401)

    def test_05_existing_user_migration_does_not_grant_super_admin(self):
        legacy_db = os.path.join(self.tmpdir.name, "pre_rbac.db")
        conn = sqlite3.connect(legacy_db)
        conn.execute("""
        CREATE TABLE job_masters (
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
        conn.execute("""
        CREATE TABLE jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            requirements_json TEXT,
            requirements_source TEXT,
            job_master_id INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """)
        conn.execute("""
        CREATE TABLE candidates (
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
        conn.execute("INSERT INTO job_masters (id, user_id, job_title) VALUES (1, 'existing-user-1', 'Old Job')")
        conn.execute("INSERT INTO job_masters (id, user_id, job_title) VALUES (2, NULL, 'Unclaimed Legacy Job')")
        conn.commit()
        conn.close()

        saved_path = db_module.DB_PATH
        try:
            db_module.DB_PATH = legacy_db
            db_module.init_db()
            migrated = db_module.get_app_user_by_supabase_id("existing-user-1")
            self.assertIsNotNone(migrated)
            self.assertEqual(migrated["role"], "interviewer")
            self.assertNotEqual(migrated["role"], "super_admin")
            self.assertEqual(db_module.get_legacy_ownership_summary()["tables"]["job_masters"], 1)
        finally:
            db_module.DB_PATH = saved_path


if __name__ == "__main__":
    unittest.main()
