"""
test_auth_isolation.py - Automated verification for Supabase JWKS JWT auth,
RBAC enforcement, legacy DB migration, and upload/evaluation flow.

Run: backend\\.venv\\Scripts\\python.exe -m unittest backend/test_auth_isolation.py -v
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
    """Minimal in-process ASGI 3.0 test client (avoids anyio portal socketpairs in sandbox)."""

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
            boundary = "----ProofHireTestBoundary7MA4YWxk"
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

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method.upper(),
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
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

    def delete(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("DELETE", path, headers=headers)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "test-kid-1"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, {"keys": [public_jwk]}


class TestSupabaseAuthAndIsolation(unittest.TestCase):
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

        cls.db_path = os.path.join(cls.tmpdir.name, "test_proofhire.db")
        cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
        os.makedirs(cls.upload_dir, exist_ok=True)
        db_module.DB_PATH = cls.db_path
        main_module.UPLOAD_DIR = cls.upload_dir

        cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
        cls.supabase_url = "https://mock-project.supabase.co"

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
        os.environ["BOOTSTRAP_SUPER_ADMIN_EMAIL"] = "a@example.com"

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

    def _make_token(
        self,
        sub: str = "11111111-1111-4111-8111-111111111111",
        email: str = "usera@example.com",
        exp_offset: int = 3600,
        issuer: str = None,
        audience: str = "authenticated",
        kid: str = "test-kid-1",
    ) -> str:
        now = int(time.time())
        payload = {
            "sub": sub,
            "email": email,
            "role": "authenticated",
            "aud": audience,
            "iss": issuer or f"{self.supabase_url}/auth/v1",
            "iat": now - 10,
            "exp": now + exp_offset,
        }
        return jwt.encode(payload, self.private_key, algorithm="RS256", headers={"kid": kid})

    def _sample_pdf_bytes(self) -> bytes:
        doc = fitz.open()
        page = doc.new_page()
        page.insert_textbox(
            fitz.Rect(50, 50, 550, 750),
            "Alex Rivera\nalex.rivera@example.com\n6 years React, Node.js, PostgreSQL, Docker, AWS experience.",
            fontsize=11,
        )
        data = doc.tobytes()
        doc.close()
        return data

    def test_01_unauthorized_requests_rejected_with_401(self):
        root_res = self.client.get("/")
        self.assertEqual(root_res.status_code, 200)

        protected_gets = [
            "/api/auth/me",
            "/api/llm/status",
            "/api/candidates",
            "/api/candidates/1",
            "/api/candidates/1/resume",
            "/api/candidates/1/download",
            "/api/jobs",
            "/api/jobs/latest",
            "/api/users",
        ]
        for path in protected_gets:
            res = self.client.get(path)
            self.assertEqual(res.status_code, 401, f"Expected 401 for missing token on {path}")

        res_bad = self.client.get("/api/candidates", headers={"Authorization": "Basic abc"})
        self.assertEqual(res_bad.status_code, 401)

        unsigned = jwt.encode(
            {
                "sub": "11111111-1111-4111-8111-111111111111",
                "aud": "authenticated",
                "iss": f"{self.supabase_url}/auth/v1",
                "exp": int(time.time()) + 300,
            },
            key=None,
            algorithm="none",
        )
        self.assertEqual(
            self.client.get("/api/candidates", headers={"Authorization": f"Bearer {unsigned}"}).status_code,
            401,
        )

        expired = self._make_token(exp_offset=-60)
        self.assertEqual(
            self.client.get("/api/candidates", headers={"Authorization": f"Bearer {expired}"}).status_code,
            401,
        )

        wrong_iss = self._make_token(issuer="https://evil.example.com/auth/v1")
        self.assertEqual(
            self.client.get("/api/candidates", headers={"Authorization": f"Bearer {wrong_iss}"}).status_code,
            401,
        )

        wrong_aud = self._make_token(audience="wrong-aud")
        self.assertEqual(
            self.client.get("/api/candidates", headers={"Authorization": f"Bearer {wrong_aud}"}).status_code,
            401,
        )

        other_key, _ = _build_rsa_jwk_and_keys()
        forged = jwt.encode(
            {
                "sub": "11111111-1111-4111-8111-111111111111",
                "aud": "authenticated",
                "iss": f"{self.supabase_url}/auth/v1",
                "exp": int(time.time()) + 300,
            },
            other_key,
            algorithm="RS256",
            headers={"kid": "test-kid-1"},
        )
        self.assertEqual(
            self.client.get("/api/candidates", headers={"Authorization": f"Bearer {forged}"}).status_code,
            401,
        )

    def test_02_rbac_isolation_and_upload_evaluation_flow(self):
        token_a = self._make_token(sub="user-aaaa-1111", email="a@example.com")
        token_b = self._make_token(sub="user-bbbb-2222", email="b@example.com")
        headers_a = {"Authorization": f"Bearer {token_a}"}
        headers_b = {"Authorization": f"Bearer {token_b}"}

        # User A bootstrapped as super_admin; User B defaults to interviewer
        me_a = self.client.get("/api/auth/me", headers=headers_a)
        self.assertEqual(me_a.status_code, 200)
        self.assertEqual(me_a.json()["user"]["id"], "user-aaaa-1111")
        self.assertEqual(me_a.json()["user"]["role"], "super_admin")

        me_b = self.client.get("/api/auth/me", headers=headers_b)
        self.assertEqual(me_b.status_code, 200)
        self.assertEqual(me_b.json()["user"]["role"], "interviewer")

        # User A creates a Job Master; Interviewer B is blocked (403)
        jm_res_a = self.client.post(
            "/api/jobs",
            headers=headers_a,
            json={"job_title": "Backend Engineer", "required_skills": ["Python", "FastAPI"]},
        )
        self.assertEqual(jm_res_a.status_code, 201)
        jm_id_a = jm_res_a.json()["job"]["id"]
        self.assertEqual(self.client.get(f"/api/jobs/{jm_id_a}", headers=headers_b).status_code, 403)

        # User A uploads and evaluates a resume
        pdf_bytes = self._sample_pdf_bytes()
        up_res = self.client.post(
            "/api/resumes/upload",
            headers=headers_a,
            data={
                "job_title": "Backend Engineer",
                "job_description": "Need Python, FastAPI, Docker, PostgreSQL experience.",
                "job_master_id": str(jm_id_a),
            },
            files=[("files", ("alex_rivera.pdf", pdf_bytes, "application/pdf"))],
        )
        self.assertEqual(up_res.status_code, 201)
        cand_id = up_res.json()["candidates"][0]["id"]

        self.assertEqual(self.client.get("/api/candidates", headers=headers_a).json()["count"], 1)
        self.assertEqual(self.client.get(f"/api/candidates/{cand_id}", headers=headers_a).status_code, 200)
        self.assertEqual(self.client.get(f"/api/candidates/{cand_id}/resume", headers=headers_a).status_code, 200)
        self.assertEqual(self.client.get(f"/api/candidates/{cand_id}/download", headers=headers_a).status_code, 200)
        self.assertEqual(self.client.post(f"/api/candidates/{cand_id}/evaluate", headers=headers_a).status_code, 200)

        # Unassigned Interviewer B sees 0 candidates and gets 403 on candidate endpoints
        self.assertEqual(self.client.get("/api/candidates", headers=headers_b).json()["count"], 0)
        self.assertEqual(self.client.get(f"/api/candidates/{cand_id}", headers=headers_b).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/candidates/{cand_id}", headers=headers_b).status_code, 403)

    def test_03_safe_legacy_db_migration_preserves_unclaimed_rows(self):
        legacy_db = os.path.join(self.tmpdir.name, "legacy_pre_auth.db")
        conn = sqlite3.connect(legacy_db)
        conn.execute("""
        CREATE TABLE job_masters (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_title TEXT NOT NULL UNIQUE COLLATE NOCASE,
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
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            requirements_json TEXT,
            requirements_source TEXT,
            job_master_id INTEGER REFERENCES job_masters(id),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """)
        conn.execute("""
        CREATE TABLE candidates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT,
            phone TEXT,
            filename TEXT NOT NULL,
            file_path TEXT NOT NULL,
            file_type TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            resume_text TEXT NOT NULL,
            uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            job_id INTEGER REFERENCES jobs(id),
            evaluation_json TEXT,
            evaluation_status TEXT DEFAULT 'pending',
            evaluation_model TEXT,
            evaluation_error TEXT,
            evaluated_at TIMESTAMP,
            job_master_id INTEGER,
            job_title_snapshot TEXT,
            job_description_snapshot TEXT
        )
        """)
        conn.execute("INSERT INTO job_masters (id, job_title) VALUES (10, 'Legacy Role')")
        conn.execute("INSERT INTO jobs (id, title, description, job_master_id) VALUES (20, 'Legacy Role', 'Desc', 10)")
        conn.execute(
            """
            INSERT INTO candidates (id, name, filename, file_path, file_type, file_size, resume_text, job_id, job_master_id)
            VALUES (30, 'Legacy Candidate', 'legacy.pdf', '/tmp/legacy.pdf', 'pdf', 100, 'Resume text', 20, 10)
            """
        )
        conn.commit()
        conn.close()

        saved_path = db_module.DB_PATH
        try:
            db_module.DB_PATH = legacy_db
            db_module.init_db()
            summary = db_module.get_legacy_ownership_summary()
            self.assertEqual(summary["tables"], {"job_masters": 1, "jobs": 1, "candidates": 1})

            # Legacy rows are preserved unowned and excluded from workspace queries
            self.assertEqual(db_module.list_job_masters(workspace_wide=True), [])
            self.assertEqual(db_module.get_all_candidates(), [])

            claimed = db_module.claim_legacy_records("admin-owner-uuid")
            self.assertEqual(claimed, {"job_masters": 1, "jobs": 1, "candidates": 1})
            self.assertEqual(len(db_module.list_job_masters(workspace_wide=True)), 1)
            self.assertEqual(len(db_module.get_all_candidates()), 1)
            self.assertEqual(db_module.list_job_masters(workspace_wide=True)[0]["id"], 10)
        finally:
            db_module.DB_PATH = saved_path


if __name__ == "__main__":
    unittest.main()
