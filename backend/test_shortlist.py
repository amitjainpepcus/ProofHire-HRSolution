"""
test_shortlist.py - Comprehensive Part 2 Candidate Shortlisting tests for ProofHire.

Covers:
  - Single and bulk candidate shortlisting tied to associated jobs
  - Job association validation (400 on mismatched job_id/job_master_id) and duplicate blocking (409)
  - Status transitions (Pending Review, Shortlisted, On Hold, Rejected, Moved to Interview) + history trail
  - Notes editing + history trail
  - Mandatory removal reason (reject blank reason, soft-remove active entry, restore without duplicate rows)
  - Search, job/status filters, sorting (date & fitScore), and summary counts
  - Candidate list/detail shortlist integration
  - RBAC: Super Admin & Admin/HR allowed; Interviewer blocked (403) & hidden from shortlist fields; 401 unauth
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
            boundary = "----ProofHireShortlistBoundary7MA4"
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

    def patch(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PATCH", path, headers=headers, json_body=json)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "shortlist-test-kid"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, {"keys": [public_jwk]}


class TestCandidateShortlisting(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "shortlist_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://shortlist-mock.supabase.co"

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

            cls.super_headers = {"Authorization": f"Bearer {cls._make_token('sub-super', 'super@proofhire.test', 'Super Lead')}"}
            cls.admin_headers = {"Authorization": f"Bearer {cls._make_token('sub-admin', 'hr@proofhire.test', 'HR Admin')}"}
            cls.int_headers = {"Authorization": f"Bearer {cls._make_token('sub-int', 'int@proofhire.test', 'Panel User')}"}

            # Bootstrap super admin & provision HR Admin + Interviewer users via /api/users
            me_sup = cls.client.get("/api/auth/me", headers=cls.super_headers)
            assert me_sup.status_code == 200, me_sup.content
            r_hr = cls.client.post(
                "/api/users",
                headers=cls.super_headers,
                json={"email": "hr@proofhire.test", "full_name": "HR Admin", "role": "admin", "is_active": True},
            )
            assert r_hr.status_code == 201, r_hr.content
            r_int = cls.client.post(
                "/api/users",
                headers=cls.super_headers,
                json={"email": "int@proofhire.test", "full_name": "Panel User", "role": "interviewer", "is_active": True},
            )
            assert r_int.status_code == 201, r_int.content

            assert cls.client.get("/api/auth/me", headers=cls.admin_headers).json()["user"]["role"] == "admin"
            assert cls.client.get("/api/auth/me", headers=cls.int_headers).json()["user"]["role"] == "interviewer"

            # Create 2 Job Master entries
            jm1 = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={"job_title": "Senior React Engineer", "required_skills": ["React", "TypeScript", "GraphQL"]},
            )
            assert jm1.status_code == 201, jm1.content
            cls.jm1_id = jm1.json()["job"]["id"]

            jm2 = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={"job_title": "Backend FastAPI Engineer", "required_skills": ["Python", "FastAPI", "SQL"]},
            )
            assert jm2.status_code == 201, jm2.content
            cls.jm2_id = jm2.json()["job"]["id"]

            # Upload 2 candidates for Job 1 and 1 candidate for Job 2
            up1 = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Senior React Engineer",
                    "job_description": "Build modern React applications with TypeScript and GraphQL.",
                    "job_master_id": str(cls.jm1_id),
                },
                files=[
                    (
                        "files",
                        (
                            "alice_react.pdf",
                            cls._make_pdf(
                                "Alice Morgan\nalice.morgan@example.com\nSenior React Engineer with 6 years React, TypeScript, GraphQL."
                            ),
                            "application/pdf",
                        ),
                    ),
                    (
                        "files",
                        (
                            "bob_react.pdf",
                            cls._make_pdf(
                                "Bob Carter\nbob.carter@example.com\nFrontend developer with 3 years React and JavaScript."
                            ),
                            "application/pdf",
                        ),
                    ),
                ],
            )
            assert up1.status_code == 201, up1.content
            cls.job1_id = up1.json()["job"]["id"]
            cls.cand1_id = up1.json()["candidates"][0]["id"]
            cls.cand2_id = up1.json()["candidates"][1]["id"]

            up2 = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Backend FastAPI Engineer",
                    "job_description": "Design Python FastAPI microservices and SQLite/PostgreSQL schemas.",
                    "job_master_id": str(cls.jm2_id),
                },
                files=[
                    (
                        "files",
                        (
                            "carol_fastapi.pdf",
                            cls._make_pdf(
                                "Carol Diaz\ncarol.diaz@example.com\nBackend Engineer with 5 years Python, FastAPI, PostgreSQL, SQL."
                            ),
                            "application/pdf",
                        ),
                    ),
                ],
            )
            assert up2.status_code == 201, up2.content
            cls.job2_id = up2.json()["job"]["id"]
            cls.cand3_id = up2.json()["candidates"][0]["id"]
        except Exception:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        if cls.jwks_patcher is not None:
            try:
                cls.jwks_patcher.stop()
            except RuntimeError:
                pass
            cls.jwks_patcher = None
        db_module.DB_PATH = cls.orig_db_path
        main_module.UPLOAD_DIR = cls.orig_upload_dir
        for k, v in cls.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        cls.tmpdir.cleanup()

    @classmethod
    def _make_token(cls, sub: str, email: str, full_name: str) -> str:
        now = int(time.time())
        payload = {
            "sub": sub,
            "email": email,
            "role": "authenticated",
            "aud": "authenticated",
            "iss": f"{cls.supabase_url}/auth/v1",
            "iat": now - 10,
            "exp": now + 3600,
            "user_metadata": {"full_name": full_name},
        }
        return jwt.encode(payload, cls.private_key, algorithm="RS256", headers={"kid": "shortlist-test-kid"})

    @classmethod
    def _make_pdf(cls, text: str) -> bytes:
        doc = fitz.open()
        page = doc.new_page()
        page.insert_textbox(fitz.Rect(50, 50, 550, 750), text, fontsize=11)
        data = doc.tobytes()
        doc.close()
        return data

    def test_01_rbac_and_unauthenticated_enforcement(self):
        # Unauthenticated -> 401
        self.assertEqual(self.client.get("/api/shortlists").status_code, 401)

        # Interviewer -> 403 across all shortlist endpoints
        self.assertEqual(self.client.get("/api/shortlists", headers=self.int_headers).status_code, 403)
        self.assertEqual(
            self.client.post(
                "/api/shortlists",
                headers=self.int_headers,
                json={"candidate_id": self.cand1_id, "job_id": self.job1_id, "status": "Shortlisted"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/shortlists/bulk",
                headers=self.int_headers,
                json={"candidate_ids": [self.cand1_id], "job_id": self.job1_id},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/candidates/{self.cand1_id}/shortlists", headers=self.int_headers).status_code,
            403,
        )

    def test_02_job_association_validation_and_single_shortlist_with_duplicate_block(self):
        # Missing candidate -> 404
        res_404 = self.client.post(
            "/api/shortlists",
            headers=self.admin_headers,
            json={"candidate_id": 999999, "job_id": self.job1_id, "status": "Shortlisted"},
        )
        self.assertEqual(res_404.status_code, 404)

        # Candidate 1 belongs to job1_id/jm1_id, so passing job2_id or jm2_id must fail with 400
        res_mismatch = self.client.post(
            "/api/shortlists",
            headers=self.admin_headers,
            json={"candidate_id": self.cand1_id, "job_id": self.job2_id, "status": "Shortlisted"},
        )
        self.assertEqual(res_mismatch.status_code, 400)
        self.assertIn("associated with", res_mismatch.json()["detail"].lower())

        res_mismatch_jm = self.client.post(
            "/api/shortlists",
            headers=self.admin_headers,
            json={"candidate_id": self.cand1_id, "job_master_id": self.jm2_id, "status": "Shortlisted"},
        )
        self.assertEqual(res_mismatch_jm.status_code, 400)

        # Valid single shortlist by Admin/HR
        res_create = self.client.post(
            "/api/shortlists",
            headers=self.admin_headers,
            json={
                "candidate_id": self.cand1_id,
                "job_id": self.job1_id,
                "status": "Shortlisted",
                "notes": "Strong TypeScript and GraphQL portfolio.",
            },
        )
        self.assertEqual(res_create.status_code, 201, res_create.content)
        shortlist = res_create.json()["shortlist"]
        self.__class__.sl1_id = shortlist["id"]
        self.assertEqual(shortlist["candidate_id"], self.cand1_id)
        self.assertEqual(shortlist["job_id"], self.job1_id)
        self.assertEqual(shortlist["status"], "Shortlisted")
        self.assertEqual(shortlist["shortlisted_by"], "sub-admin")
        self.assertEqual(shortlist["shortlisted_by_name"], "HR Admin")
        self.assertEqual(shortlist["notes"], "Strong TypeScript and GraphQL portfolio.")
        self.assertEqual(len(shortlist["history"]), 1)
        self.assertEqual(shortlist["history"][0]["action"], "created")

        # Duplicate shortlist for same (candidate_id, job_id) -> 409 Conflict
        res_dup = self.client.post(
            "/api/shortlists",
            headers=self.super_headers,
            json={"candidate_id": self.cand1_id, "job_id": self.job1_id, "status": "Pending Review"},
        )
        self.assertEqual(res_dup.status_code, 409)

    def test_03_bulk_shortlist_with_duplicate_skip_and_filters(self):
        # Bulk shortlist cand1 (already shortlisted -> skipped) & cand2 (eligible -> created) under job1
        res_bulk = self.client.post(
            "/api/shortlists/bulk",
            headers=self.super_headers,
            json={
                "candidate_ids": [self.cand1_id, self.cand2_id],
                "job_id": self.job1_id,
                "status": "Pending Review",
                "notes": "Bulk review batch",
            },
        )
        self.assertEqual(res_bulk.status_code, 201, res_bulk.content)
        body = res_bulk.json()
        self.assertEqual(body["created_count"], 1)
        self.assertEqual(body["skipped_count"], 1)
        self.__class__.sl2_id = body["shortlists"][0]["id"]

        # Shortlist cand3 under its own job2
        res_c3 = self.client.post(
            "/api/shortlists",
            headers=self.admin_headers,
            json={
                "candidate_id": self.cand3_id,
                "job_id": self.job2_id,
                "status": "Moved to Interview",
                "notes": "FastAPI specialist",
            },
        )
        self.assertEqual(res_c3.status_code, 201)
        self.__class__.sl3_id = res_c3.json()["shortlist"]["id"]

        # Verify summary counts & filters on GET /api/shortlists
        res_all = self.client.get("/api/shortlists", headers=self.admin_headers)
        self.assertEqual(res_all.status_code, 200)
        all_data = res_all.json()
        self.assertEqual(all_data["count"], 3)
        self.assertEqual(all_data["summary"]["total"], 3)
        self.assertEqual(all_data["summary"]["shortlisted"], 1)
        self.assertEqual(all_data["summary"]["pending_review"], 1)
        self.assertEqual(all_data["summary"]["moved_to_interview"], 1)

        # Search by candidate name or email & filter by job_title/status
        res_q = self.client.get("/api/shortlists?q=carol.diaz@example.com", headers=self.admin_headers)
        self.assertEqual(res_q.json()["count"], 1)
        self.assertEqual(res_q.json()["shortlists"][0]["candidate_id"], self.cand3_id)

        res_job = self.client.get(
            "/api/shortlists?job_title=Senior%20React%20Engineer&sort_by=score-desc",
            headers=self.admin_headers,
        )
        self.assertEqual(res_job.json()["count"], 2)
        scores = [item["fitScore"] for item in res_job.json()["shortlists"]]
        self.assertEqual(scores, sorted(scores, reverse=True))

        res_status = self.client.get("/api/shortlists?status=Pending%20Review", headers=self.admin_headers)
        self.assertEqual(res_status.json()["count"], 1)
        self.assertEqual(res_status.json()["shortlists"][0]["id"], self.sl2_id)

    def test_04_status_transitions_notes_edit_and_history(self):
        # Change status sl2: Pending Review -> On Hold -> Moved to Interview
        r1 = self.client.patch(
            f"/api/shortlists/{self.sl2_id}/status",
            headers=self.admin_headers,
            json={"status": "On Hold", "reason": "Waiting on frontend coding challenge"},
        )
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.json()["shortlist"]["status"], "On Hold")

        r2 = self.client.patch(
            f"/api/shortlists/{self.sl2_id}/status",
            headers=self.super_headers,
            json={"status": "Moved to Interview", "notes": "Schedule technical panel next."},
        )
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json()["shortlist"]["status"], "Moved to Interview")

        # Update notes separately
        r_notes = self.client.patch(
            f"/api/shortlists/{self.sl2_id}/notes",
            headers=self.admin_headers,
            json={"notes": "Updated HR note: strong portfolio review."},
        )
        self.assertEqual(r_notes.status_code, 200)
        self.assertEqual(r_notes.json()["shortlist"]["notes"], "Updated HR note: strong portfolio review.")

        # Verify history has created, status_changed x2, notes_updated
        detail = self.client.get(f"/api/shortlists/{self.sl2_id}", headers=self.admin_headers)
        self.assertEqual(detail.status_code, 200)
        actions = [h["action"] for h in detail.json()["shortlist"]["history"]]
        self.assertIn("created", actions)
        self.assertEqual(actions.count("status_changed"), 2)
        self.assertIn("notes_updated", actions)

    def test_05_candidate_detail_and_interviewer_isolation(self):
        # Admin sees shortlists & shortlistHistory on GET /api/candidates/{id}
        admin_cand = self.client.get(f"/api/candidates/{self.cand1_id}", headers=self.admin_headers)
        self.assertEqual(admin_cand.status_code, 200)
        c_payload = admin_cand.json()["candidate"]
        self.assertGreaterEqual(len(c_payload.get("shortlists", [])), 1)
        self.assertGreaterEqual(len(c_payload.get("shortlistHistory", [])), 1)

        # Even if cand1 is assigned to the interviewer, GET /api/candidates/{id} must NOT leak shortlist fields
        assign = self.client.post(
            f"/api/candidates/{self.cand1_id}/assignments",
            headers=self.admin_headers,
            json={"interviewer_user_id": "sub-int", "notes": "Technical screen"},
        )
        self.assertEqual(assign.status_code, 201, assign.content)

        int_cand = self.client.get(f"/api/candidates/{self.cand1_id}", headers=self.int_headers)
        self.assertEqual(int_cand.status_code, 200)
        int_payload = int_cand.json()["candidate"]
        self.assertNotIn("shortlists", int_payload)
        self.assertNotIn("shortlistHistory", int_payload)

        # Interviewer still gets 403 on update/remove endpoints even for existing shortlist IDs
        self.assertEqual(
            self.client.patch(
                f"/api/shortlists/{self.sl1_id}/status",
                headers=self.int_headers,
                json={"status": "Rejected"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                f"/api/shortlists/{self.sl1_id}/remove",
                headers=self.int_headers,
                json={"reason": "Not authorized"},
            ).status_code,
            403,
        )

    def test_06_mandatory_removal_reason_and_clean_re_shortlist(self):
        # Blank or whitespace reason must fail validation (422)
        bad_blank = self.client.post(
            f"/api/shortlists/{self.sl1_id}/remove",
            headers=self.admin_headers,
            json={"reason": "   "},
        )
        self.assertEqual(bad_blank.status_code, 422)

        # Valid removal with mandatory reason
        ok_remove = self.client.post(
            f"/api/shortlists/{self.sl1_id}/remove",
            headers=self.admin_headers,
            json={"reason": "Candidate withdrew due to relocation timing."},
        )
        self.assertEqual(ok_remove.status_code, 200)
        removed_rec = ok_remove.json()["shortlist"]
        self.assertTrue(removed_rec["is_removed"])
        self.assertEqual(removed_rec["removal_reason"], "Candidate withdrew due to relocation timing.")

        # Active GET /api/shortlists should no longer include sl1_id
        active = self.client.get("/api/shortlists", headers=self.admin_headers).json()
        active_ids = [s["id"] for s in active["shortlists"]]
        self.assertNotIn(self.sl1_id, active_ids)

        # Attempting to update status of a removed shortlist returns 400
        self.assertEqual(
            self.client.patch(
                f"/api/shortlists/{self.sl1_id}/status",
                headers=self.admin_headers,
                json={"status": "Shortlisted"},
            ).status_code,
            400,
        )

        # Re-shortlisting the same (cand1_id, job1_id) restores cleanly without creating duplicate DB rows
        res_restore = self.client.post(
            "/api/shortlists",
            headers=self.super_headers,
            json={
                "candidate_id": self.cand1_id,
                "job_id": self.job1_id,
                "status": "Shortlisted",
                "notes": "Re-engaged for remote option",
            },
        )
        self.assertEqual(res_restore.status_code, 201)
        restored = res_restore.json()["shortlist"]
        self.assertEqual(restored["id"], self.sl1_id)
        self.assertFalse(restored["is_removed"])
        self.assertEqual(restored["status"], "Shortlisted")
        self.assertIn("restored", [h["action"] for h in restored["history"]])

        # Confirm single row in SQLite for (cand1_id, job1_id)
        conn = sqlite3.connect(self.db_path)
        try:
            row_count = conn.execute(
                "SELECT COUNT(*) FROM shortlists WHERE candidate_id = ? AND job_id = ?",
                (self.cand1_id, self.job1_id),
            ).fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(row_count, 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
