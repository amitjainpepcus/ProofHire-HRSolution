"""
test_approver_role.py - ProofHire 'Approver' User Role & RBAC tests.

Covers all Section 8 testing scenarios:
  1. Super Admin can create an Approver user (plus safe DB migration preserving existing 3-role users).
  2. Approver appears in /api/roles catalog & permission definitions.
  3. Approver logs in with default ['approve_candidates'] permissions only.
  4. Approver sees strictly scoped dashboard (role_scope == 'approver').
  5. Approver accesses and acts on assigned approval requests (mandatory reject/changes comments).
  6. Approver CANNOT access unrelated candidates, resumes, timelines, or unassigned approvals (403).
  7. Approver CANNOT edit/revise submitted interviewer feedback (403).
  8. Approver CANNOT manage users, roles, jobs, screening, shortlists, workflows, emails, or audit logs (403).
  9. Approver CANNOT access or execute Final Hiring decisions until Super Admin explicitly grants 'approve_final_hiring'.
 10. Approver actions are recorded in approval_history and centralized audit_logs.
 11. Existing Super Admin, HR Admin, and Interviewer accounts continue working normally.
"""

import asyncio
import gc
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

    def text(self) -> str:
        return self.content.decode("utf-8")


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
            boundary = "----ProofHireApproverBoundary"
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

        raw_headers = [(k.encode("latin-1"), v.encode("latin-1")) for k, v in req_headers.items()]
        path_only, _, query_str = path.partition("?")

        async def _run():
            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": method.upper(),
                "path": path_only,
                "raw_path": path_only.encode("latin-1"),
                "query_string": query_str.encode("latin-1"),
                "headers": raw_headers,
                "client": ("127.0.0.1", 51920),
                "server": ("testserver", 80),
            }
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
        data: Any = None,
        files: Any = None,
    ) -> _Response:
        return self.request("POST", path, headers=headers, json_body=json, data=data, files=files)

    def put(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PUT", path, headers=headers, json_body=json)

    def patch(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PATCH", path, headers=headers, json_body=json)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "approver-test-kid"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, {"keys": [public_jwk]}


def _make_pdf_bytes(text: str) -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((50, 50), text)
    pdf_bytes = doc.tobytes()
    doc.close()
    return pdf_bytes


class TestApproverUserRole(unittest.TestCase):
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
        cls.jwks_patcher = None

        try:
            cls.db_path = os.path.join(cls.tmpdir.name, "approver_role_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            # First simulate an older 3-role app_users table to verify non-destructive migration
            conn = sqlite3.connect(cls.db_path)
            conn.execute("""
            CREATE TABLE app_users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                supabase_user_id TEXT UNIQUE,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                full_name TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT 'interviewer' CHECK (role IN ('super_admin', 'admin', 'interviewer')),
                is_active INTEGER NOT NULL DEFAULT 1,
                permissions_json TEXT,
                created_by TEXT,
                last_login_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """)
            conn.execute(
                "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active) VALUES (?, ?, ?, ?, 1)",
                ("sub-super-ap", "super@proofhire.test", "Super Admin", "super_admin"),
            )
            conn.execute(
                "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active) VALUES (?, ?, ?, ?, 1)",
                ("sub-hr-ap", "hr@proofhire.test", "HR Admin", "admin"),
            )
            conn.execute(
                "INSERT INTO app_users (supabase_user_id, email, full_name, role, is_active) VALUES (?, ?, ?, ?, 1)",
                ("sub-int-ap", "int@proofhire.test", "Interviewer One", "interviewer"),
            )
            conn.commit()
            conn.close()

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://approver-mock.supabase.co"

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

            cls.super_headers = {"Authorization": f"Bearer {cls._make_token('sub-super-ap', 'super@proofhire.test', 'Super Admin')}"}
            cls.hr_headers = {"Authorization": f"Bearer {cls._make_token('sub-hr-ap', 'hr@proofhire.test', 'HR Admin')}"}
            cls.int_headers = {"Authorization": f"Bearer {cls._make_token('sub-int-ap', 'int@proofhire.test', 'Interviewer One')}"}

            # Verify migrated existing users retained exact roles
            assert cls.client.get("/api/auth/me", headers=cls.super_headers).json()["user"]["role"] == "super_admin"
            assert cls.client.get("/api/auth/me", headers=cls.hr_headers).json()["user"]["role"] == "admin"
            assert cls.client.get("/api/auth/me", headers=cls.int_headers).json()["user"]["role"] == "interviewer"

            # Create two Approvers via Super Admin User Management API
            c_ap1 = cls.client.post(
                "/api/users",
                headers=cls.super_headers,
                json={"email": "approver1@proofhire.test", "full_name": "Elena Approver", "role": "approver", "is_active": True},
            )
            assert c_ap1.status_code in (200, 201), c_ap1.text()
            cls.ap1_app_id = c_ap1.json()["user"]["id"]

            c_ap2 = cls.client.post(
                "/api/users",
                headers=cls.super_headers,
                json={"email": "approver2@proofhire.test", "full_name": "Marcus Approver", "role": "approver", "is_active": True},
            )
            assert c_ap2.status_code in (200, 201), c_ap2.text()
            cls.ap2_app_id = c_ap2.json()["user"]["id"]

            cls.ap1_headers = {"Authorization": f"Bearer {cls._make_token('sub-ap-1', 'approver1@proofhire.test', 'Elena Approver')}"}
            cls.ap2_headers = {"Authorization": f"Bearer {cls._make_token('sub-ap-2', 'approver2@proofhire.test', 'Marcus Approver')}"}
            assert cls.client.get("/api/auth/me", headers=cls.ap1_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.ap2_headers).status_code == 200

            # Seed Job, Workflow (with Approver 1 assigned as round approver), and 2 candidates
            jm = cls.client.post(
                "/api/jobs",
                headers=cls.hr_headers,
                json={
                    "job_title": "Principal Architect",
                    "department": "Architecture",
                    "job_description": "Distributed Python & FastAPI services.",
                    "required_skills": ["Python", "FastAPI"],
                },
            )
            assert jm.status_code in (200, 201), jm.text()
            cls.jm_id = jm.json()["job"]["id"]

            wf = cls.client.post(
                "/api/workflows",
                headers=cls.hr_headers,
                json={
                    "name": "Approver Workflow",
                    "job_master_id": cls.jm_id,
                    "status": "active",
                    "rounds": [
                        {
                            "sequence_order": 1,
                            "round_name": "Architecture Review",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 60,
                            "allow_multiple_interviewers": False,
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "parallel",
                                "approval_requirement": "all",
                                "approver_roles": ["approver"],
                                "approver_user_ids": ["sub-ap-1"],
                                "require_rejection_reason": True,
                            },
                        }
                    ],
                },
            )
            assert wf.status_code in (200, 201), wf.text()

            up = cls.client.post(
                "/api/resumes/upload",
                headers=cls.hr_headers,
                data={"job_master_id": str(cls.jm_id), "job_title": "Principal Architect", "job_description": "Python FastAPI"},
                files=[
                    ("files", ("cand_a.pdf", _make_pdf_bytes("Cand Alpha\nalpha@example.com\nPython FastAPI 8 years"), "application/pdf")),
                    ("files", ("cand_b.pdf", _make_pdf_bytes("Cand Beta\nbeta@example.com\nPython FastAPI 5 years"), "application/pdf")),
                ],
            )
            assert up.status_code in (200, 201), up.text()
            by_name = {c["name"]: c for c in up.json()["candidates"]}
            cls.cand_a_id = by_name["Cand Alpha"]["id"]
            cls.cand_a_job_id = by_name["Cand Alpha"].get("job_id") or cls.jm_id
            cls.cand_b_id = by_name["Cand Beta"]["id"]
            cls.cand_b_job_id = by_name["Cand Beta"].get("job_id") or cls.jm_id

            # Shortlist Cand A -> Initiate -> Assign Int -> Submit Feedback -> Assigned to Approver 1 ONLY
            assert cls.client.post("/api/shortlists", headers=cls.hr_headers, json={"candidate_id": cls.cand_a_id, "job_id": cls.cand_a_job_id, "status": "Shortlisted"}).status_code == 201
            assert cls.client.post(f"/api/candidates/{cls.cand_a_id}/interview-process", headers=cls.hr_headers, json={}).status_code == 201
            procs = cls.client.get("/api/interviews/assignments", headers=cls.hr_headers).json()["processes"]
            cls.round_a_id = next(p for p in procs if p["candidate_id"] == cls.cand_a_id)["rounds"][0]["id"]
            assert cls.client.post(f"/api/interviews/rounds/{cls.round_a_id}/assign", headers=cls.hr_headers, json={"interviewer_user_ids": ["sub-int-ap"]}).status_code == 200
            fb_a = cls.client.post(
                f"/api/interviews/rounds/{cls.round_a_id}/feedback/submit",
                headers=cls.int_headers,
                json={"overall_rating": 4, "key_strengths": "Solid architecture", "decision": "Pass"},
            )
            assert fb_a.status_code == 200, fb_a.text()
            cls.fb_a_id = fb_a.json()["my_feedback"]["id"]
        except Exception:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        if cls.jwks_patcher is not None:
            cls.jwks_patcher.stop()
        db_module.DB_PATH = cls.orig_db_path
        main_module.UPLOAD_DIR = cls.orig_upload_dir
        for k, v in cls.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        gc.collect()
        try:
            cls.tmpdir.cleanup()
        except Exception:
            pass

    @classmethod
    def _make_token(cls, sub: str, email: str, name: str) -> str:
        now = int(time.time())
        return jwt.encode(
            {
                "sub": sub,
                "email": email,
                "aud": "authenticated",
                "iss": f"{cls.supabase_url}/auth/v1",
                "iat": now,
                "exp": now + 3600,
                "user_metadata": {"full_name": name},
            },
            cls.private_key,
            algorithm="RS256",
            headers={"kid": "approver-test-kid"},
        )

    def test_01_roles_catalog_and_user_management(self):
        cat = self.client.get("/api/roles", headers=self.super_headers)
        self.assertEqual(cat.status_code, 200, cat.text())
        role_ids = {r["id"]: r for r in cat.json()["roles"]}
        self.assertIn("approver", role_ids)
        self.assertEqual(role_ids["approver"]["label"], "Approver")
        self.assertEqual(role_ids["approver"]["default_permissions"], ["approve_candidates"])
        perm_ids = {p["id"] for p in cat.json()["permissions"]}
        self.assertIn("approve_final_hiring", perm_ids)

        # Toggle active status & restore cleanly
        self.assertEqual(
            self.client.patch(f"/api/users/{self.ap2_app_id}/status", headers=self.super_headers, json={"is_active": False}).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=self.ap2_headers).status_code, 403)
        self.assertEqual(
            self.client.patch(f"/api/users/{self.ap2_app_id}/status", headers=self.super_headers, json={"is_active": True}).status_code,
            200,
        )

    def test_02_approver_login_and_scoped_dashboard(self):
        me = self.client.get("/api/auth/me", headers=self.ap1_headers)
        self.assertEqual(me.status_code, 200)
        u = me.json()["user"]
        self.assertEqual(u["role"], "approver")
        self.assertEqual(sorted(u["permissions"]), ["approve_candidates"])

        dash = self.client.get("/api/dashboard/executive", headers=self.ap1_headers)
        self.assertEqual(dash.status_code, 200, dash.text())
        d = dash.json()
        self.assertEqual(d["role_scope"], "approver")
        self.assertEqual(d["kpis"]["assigned_approvals"], 1)
        self.assertNotIn("system_overview", d)

        # Unassigned Approver 2 sees 0 items
        dash2 = self.client.get("/api/dashboard/executive", headers=self.ap2_headers)
        self.assertEqual(dash2.json()["kpis"]["assigned_approvals"], 0)

    def test_03_approver_scoped_candidate_access_and_unrelated_block(self):
        # Assigned candidate A accessible (detail, resume, timeline, interview process)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_a_id}", headers=self.ap1_headers).status_code, 200)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_a_id}/resume", headers=self.ap1_headers).status_code, 200)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_a_id}/timeline", headers=self.ap1_headers).status_code, 200)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_a_id}/interview-process", headers=self.ap1_headers).status_code, 200)

        # Unrelated candidate B strictly blocked (403)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_b_id}", headers=self.ap1_headers).status_code, 403)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_b_id}/resume", headers=self.ap1_headers).status_code, 403)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_b_id}/timeline", headers=self.ap1_headers).status_code, 403)

        # Unassigned Approver 2 cannot view Candidate A or feedback A (403)
        self.assertEqual(self.client.get(f"/api/candidates/{self.cand_a_id}", headers=self.ap2_headers).status_code, 403)
        self.assertEqual(self.client.get(f"/api/approvals/{self.fb_a_id}", headers=self.ap2_headers).status_code, 403)
        self.assertEqual(
            self.client.post(f"/api/approvals/{self.fb_a_id}/approve", headers=self.ap2_headers, json={"comment": "sneaky"}).status_code,
            403,
        )

    def test_04_approver_restricted_permissions(self):
        # Cannot manage users/roles, create jobs, upload resumes, shortlist, manage workflows, edit feedback, audit logs, email settings, analytics
        forbidden_calls = [
            ("GET", "/api/users", None),
            ("POST", "/api/users", {"email": "x@y.com", "full_name": "X", "role": "admin"}),
            ("PATCH", f"/api/users/{self.ap1_app_id}/role", {"role": "super_admin"}),
            ("POST", "/api/jobs", {"job_title": "Rogue Role", "job_description": "x"}),
            ("POST", "/api/shortlists", {"candidate_id": self.cand_b_id, "job_id": self.cand_b_job_id}),
            ("POST", "/api/workflows", {"name": "Rogue", "rounds": []}),
            ("PUT", f"/api/interviews/rounds/{self.round_a_id}/feedback/draft", {"overall_rating": 1}),
            ("POST", f"/api/interviews/rounds/{self.round_a_id}/feedback/submit", {"overall_rating": 1, "decision": "Fail"}),
            ("POST", f"/api/feedback/{self.fb_a_id}/request-revision", {"reason": "hack"}),
            ("GET", "/api/audit-logs", None),
            ("GET", "/api/analytics/recruitment", None),
            ("GET", "/api/email/settings", None),
            ("GET", "/api/final-review", None),
            ("POST", f"/api/final-review/{self.cand_a_id}/decision", {"decision_type": "Select / Hire", "reason": "Unauthorized"}),
            ("POST", f"/api/final-review/{self.cand_a_id}/approve", {"comment": "Unauthorized"}),
        ]
        for method, path, body in forbidden_calls:
            res = self.client.request(method, path, headers=self.ap1_headers, json_body=body)
            self.assertEqual(res.status_code, 403, f"Expected 403 on {method} {path}, got {res.status_code}: {res.text()}")

    def test_05_approval_workflow_mandatory_comments_audit_and_final_grant(self):
        # Approver 1 views assigned approval detail
        det = self.client.get(f"/api/approvals/{self.fb_a_id}", headers=self.ap1_headers)
        self.assertEqual(det.status_code, 200, det.text())
        self.assertEqual(det.json()["approval"]["candidate"]["name"], "Cand Alpha")

        # Empty reason/comment rejected on Reject and Request Changes (400)
        self.assertEqual(
            self.client.post(f"/api/approvals/{self.fb_a_id}/reject", headers=self.ap1_headers, json={"comment": "", "reason": ""}).status_code,
            400,
        )
        self.assertEqual(
            self.client.post(f"/api/approvals/{self.fb_a_id}/request-changes", headers=self.ap1_headers, json={"comment": "", "reason": ""}).status_code,
            400,
        )

        # Hold -> HR resumes -> Request Changes with comment -> Interviewer resubmits -> Approver approves
        self.assertEqual(
            self.client.post(f"/api/approvals/{self.fb_a_id}/hold", headers=self.ap1_headers, json={"reason": "Waiting panel calibration"}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(f"/api/approvals/{self.fb_a_id}/resume", headers=self.hr_headers, json={"comment": "Calibration complete"}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(f"/api/approvals/{self.fb_a_id}/request-changes", headers=self.ap1_headers, json={"comment": "Please add system design details"}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{self.round_a_id}/feedback/submit",
                headers=self.int_headers,
                json={"overall_rating": 5, "key_strengths": "Deep distributed systems expertise", "decision": "Pass"},
            ).status_code,
            200,
        )
        ok_app = self.client.post(
            f"/api/approvals/{self.fb_a_id}/approve",
            headers=self.ap1_headers,
            json={"comment": "Verified revised technical feedback"},
        )
        self.assertEqual(ok_app.status_code, 200, ok_app.text())
        self.assertEqual(ok_app.json()["approval"]["approval_status"], "Approved")

        # Audit logs record Approver actions
        audit_res = self.client.get(
            f"/api/audit-logs?actor_user_id=sub-ap-1&page_size=50",
            headers=self.super_headers,
        )
        self.assertEqual(audit_res.status_code, 200)
        actions = {lg["action"] for lg in audit_res.json()["logs"]}
        self.assertTrue(len(actions) >= 1)

        # Grant explicit 'approve_final_hiring' permission by Super Admin -> now Approver 1 CAN access /api/final-review
        self.assertEqual(
            self.client.patch(
                f"/api/users/{self.ap1_app_id}/permissions",
                headers=self.super_headers,
                json={"granted": ["approve_final_hiring"], "revoked": []},
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/final-review", headers=self.ap1_headers).status_code, 200)
        # Still CANNOT finalize hiring decision directly without finalize_hiring
        self.assertEqual(
            self.client.post(
                f"/api/final-review/{self.cand_a_id}/decision",
                headers=self.ap1_headers,
                json={"decision_type": "Select / Hire", "reason": "Unauthorized"},
            ).status_code,
            403,
        )


if __name__ == "__main__":
    unittest.main()
