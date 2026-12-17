"""
test_analytics_audit.py - Part 12 Executive Dashboard, Recruitment Analytics,
Candidate Timeline, Centralized Audit Logs, and CSV Reports test suite.

Covers all 17 Section 14 scenarios using an isolated temporary SQLite database.
"""

import asyncio
import csv
import io
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import jwt
import pymupdf as fitz
from cryptography.hazmat.primitives.asymmetric import rsa

import auth as auth_module
import database as db_module
import main as main_module
import audit_timeline_service as audit_svc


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
            boundary = "----ProofHireAnalyticsBoundary12"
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
                "client": ("127.0.0.1", 51912),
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

    def delete(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("DELETE", path, headers=headers)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "analytics-test-kid"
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


class TestAnalyticsTimelineAndAuditLogs(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "analytics_audit_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://analytics-mock.supabase.co"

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

            cls.super_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-super-12', 'super@proofhire.test', 'Super Admin')}"
            }
            cls.hr_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-hr-12', 'hr@proofhire.test', 'HR Manager')}"
            }
            cls.int1_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-int1-12', 'int1@proofhire.test', 'Panelist Alpha')}"
            }
            cls.int2_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-int2-12', 'int2@proofhire.test', 'Panelist Beta')}"
            }

            for h in (cls.super_headers, cls.hr_headers, cls.int1_headers, cls.int2_headers):
                assert cls.client.get("/api/auth/me", headers=h).status_code == 200

            users = cls.client.get("/api/users", headers=cls.super_headers).json()["users"]
            by_email = {u["email"]: u["id"] for u in users}
            cls.super_uid = by_email["super@proofhire.test"]
            cls.hr_uid = by_email["hr@proofhire.test"]
            cls.int1_uid = by_email["int1@proofhire.test"]
            cls.int2_uid = by_email["int2@proofhire.test"]

            cls.client.patch(
                f"/api/users/{cls.hr_uid}/role",
                headers=cls.super_headers,
                json={"role": "admin"},
            )

            # Create 2 Jobs (Platform Engineering + Product Design)
            j1 = cls.client.post(
                "/api/jobs",
                headers=cls.hr_headers,
                json={
                    "job_title": "Staff Backend Engineer",
                    "department": "Platform",
                    "job_description": "Build scalable Python & SQL APIs.",
                    "required_skills": ["Python", "SQL", "FastAPI"],
                },
            )
            assert j1.status_code in (200, 201), j1.text()
            cls.jm1_id = j1.json()["job"]["id"]

            j2 = cls.client.post(
                "/api/jobs",
                headers=cls.hr_headers,
                json={
                    "job_title": "Frontend UI Engineer",
                    "department": "Product",
                    "job_description": "React UI and CSS architecture.",
                    "required_skills": ["React", "JavaScript", "CSS"],
                },
            )
            assert j2.status_code in (200, 201), j2.text()
            cls.jm2_id = j2.json()["job"]["id"]

            # Create active workflow on Job 1
            wf = cls.client.post(
                "/api/workflows",
                headers=cls.hr_headers,
                json={
                    "name": "Engineering 2-Round Flow",
                    "job_master_id": cls.jm1_id,
                    "status": "active",
                    "rounds": [
                        {
                            "sequence_order": 1,
                            "round_name": "Technical Round 1",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 60,
                            "allow_multiple_interviewers": False,
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "parallel",
                                "approval_requirement": "all",
                                "approver_user_ids": ["sub-super-12"],
                            },
                        },
                    ],
                },
            )
            assert wf.status_code in (200, 201), wf.text()

            # Upload 2 candidates for Job 1 + 1 multi-job candidate sharing email across Job 1 and Job 2
            up1 = cls.client.post(
                "/api/resumes/upload",
                headers=cls.hr_headers,
                data={
                    "job_master_id": str(cls.jm1_id),
                    "job_title": "Staff Backend Engineer",
                    "job_description": "Build scalable Python & SQL APIs.",
                },
                files=[
                    (
                        "files",
                        (
                            "alice.pdf",
                            _make_pdf_bytes("Alice Rivers\nalice.multi@example.com\nPython SQL FastAPI 6 years"),
                            "application/pdf",
                        ),
                    ),
                    (
                        "files",
                        (
                            "bob.pdf",
                            _make_pdf_bytes("Bob Stone\nbob.stone@example.com\nPython SQL 5 years"),
                            "application/pdf",
                        ),
                    ),
                ],
            )
            assert up1.status_code in (200, 201), up1.text()
            up1_cands = {c["name"]: c for c in up1.json()["candidates"]}
            cls.cand_alice_j1_id = up1_cands["Alice Rivers"]["id"]
            cls.cand_alice_job1_id = up1_cands["Alice Rivers"].get("job_id") or up1_cands["Alice Rivers"].get("jobId") or cls.jm1_id
            cls.cand_bob_j1_id = up1_cands["Bob Stone"]["id"]
            cls.cand_bob_job1_id = up1_cands["Bob Stone"].get("job_id") or up1_cands["Bob Stone"].get("jobId") or cls.jm1_id

            up2 = cls.client.post(
                "/api/resumes/upload",
                headers=cls.hr_headers,
                data={
                    "job_master_id": str(cls.jm2_id),
                    "job_title": "Frontend UI Engineer",
                    "job_description": "React UI and CSS architecture.",
                },
                files=[
                    (
                        "files",
                        (
                            "alice_fe.pdf",
                            _make_pdf_bytes("Alice Rivers\nalice.multi@example.com\nReact JavaScript CSS 4 years"),
                            "application/pdf",
                        ),
                    ),
                ],
            )
            assert up2.status_code in (200, 201), up2.text()
            alice_fe = up2.json()["candidates"][0]
            cls.cand_alice_j2_id = alice_fe["id"]
            cls.cand_alice_job2_id = alice_fe.get("job_id") or alice_fe.get("jobId") or cls.jm2_id

            # Shortlist Alice (Job 1) & Bob (Job 1) & Alice (Job 2) -> Test multi-job separation
            for cid, jid in (
                (cls.cand_alice_j1_id, cls.cand_alice_job1_id),
                (cls.cand_bob_j1_id, cls.cand_bob_job1_id),
                (cls.cand_alice_j2_id, cls.cand_alice_job2_id),
            ):
                sl = cls.client.post(
                    "/api/shortlists",
                    headers=cls.hr_headers,
                    json={"candidate_id": cid, "job_id": jid, "status": "Shortlisted", "notes": "Strong match"},
                )
                assert sl.status_code in (200, 201), sl.text()

            # Initiate interview processes for Alice Job 1 and Bob Job 1
            proc = cls.client.post(
                f"/api/candidates/{cls.cand_alice_j1_id}/interview-process",
                headers=cls.hr_headers,
                json={"notes": "Start technical loop"},
            )
            assert proc.status_code in (200, 201), proc.text()

            proc_b = cls.client.post(
                f"/api/candidates/{cls.cand_bob_j1_id}/interview-process",
                headers=cls.hr_headers,
                json={"notes": "Start Bob technical"},
            )
            assert proc_b.status_code in (200, 201), proc_b.text()

            procs = cls.client.get("/api/interviews/assignments", headers=cls.hr_headers).json()["processes"]
            cls.alice_round_id = next(p for p in procs if p["candidate_id"] == cls.cand_alice_j1_id)["rounds"][0]["id"]
            cls.bob_round_id = next(p for p in procs if p["candidate_id"] == cls.cand_bob_j1_id)["rounds"][0]["id"]

            # Assign & Schedule Alice Round 1 (yesterday/past so completed) for Int1
            d_past = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
            self_a = cls.client.post(
                f"/api/interviews/rounds/{cls.alice_round_id}/assign",
                headers=cls.hr_headers,
                json={"interviewer_user_ids": ["sub-int1-12"]},
            )
            assert self_a.status_code == 200, self_a.text()
            sched_a = cls.client.post(
                f"/api/interviews/rounds/{cls.alice_round_id}/schedule",
                headers=cls.hr_headers,
                json={
                    "interview_date": d_past,
                    "start_time": "10:00",
                    "end_time": "11:00",
                    "timezone": "UTC",
                    "interview_mode": "Online",
                    "meeting_location": "https://meet.example.com/alice-r1",
                },
            )
            assert sched_a.status_code == 200, sched_a.text()

            # Assign & Schedule Bob Round 1 (tomorrow/upcoming) for Int2
            d_future = (datetime.now(timezone.utc) + timedelta(days=2)).strftime("%Y-%m-%d")
            self_b = cls.client.post(
                f"/api/interviews/rounds/{cls.bob_round_id}/assign",
                headers=cls.hr_headers,
                json={"interviewer_user_ids": ["sub-int2-12"]},
            )
            assert self_b.status_code == 200, self_b.text()
            sched_b = cls.client.post(
                f"/api/interviews/rounds/{cls.bob_round_id}/schedule",
                headers=cls.hr_headers,
                json={
                    "interview_date": d_future,
                    "start_time": "14:00",
                    "end_time": "15:00",
                    "timezone": "UTC",
                    "interview_mode": "Online",
                    "meeting_location": "https://meet.example.com/bob-r1",
                },
            )
            assert sched_b.status_code == 200, sched_b.text()

            # Mark Alice Round 1 Completed & Submit Interview Feedback -> triggers pending approval
            conn_up = sqlite3.connect(cls.db_path)
            conn_up.execute(
                "UPDATE candidate_interview_rounds SET status = 'Completed', completed_at = CURRENT_TIMESTAMP WHERE id = ?",
                (cls.alice_round_id,),
            )
            conn_up.commit()
            conn_up.close()

            fb = cls.client.post(
                f"/api/interviews/rounds/{cls.alice_round_id}/feedback/submit",
                headers=cls.int1_headers,
                json={
                    "overall_rating": 4,
                    "key_strengths": "Excellent systems design skills.",
                    "decision": "Pass",
                    "summary": "Strong SQL and FastAPI depth.",
                },
            )
            assert fb.status_code == 200, fb.text()

            # Update notification settings to verify Settings audit capture (requires manage_settings / Super Admin)
            ns = cls.client.put(
                "/api/notifications/rules",
                headers=cls.super_headers,
                json={"feedback_reminder_hours": 12, "max_reminders": 3},
            )
            assert ns.status_code == 200, ns.text()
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
        import gc
        gc.collect()
        try:
            cls.tmpdir.cleanup()
        except Exception:
            pass

    @classmethod
    def _make_token(cls, sub: str, email: str, name: str) -> str:
        now = int(time.time())
        payload = {
            "sub": sub,
            "email": email,
            "aud": "authenticated",
            "iss": f"{cls.supabase_url}/auth/v1",
            "iat": now,
            "exp": now + 3600,
            "user_metadata": {"full_name": name},
        }
        return jwt.encode(
            payload,
            cls.private_key,
            algorithm="RS256",
            headers={"kid": "analytics-test-kid"},
        )

    def test_01_executive_dashboard_kpis_and_deltas(self):
        res = self.client.get("/api/dashboard/executive", headers=self.super_headers)
        self.assertEqual(res.status_code, 200, res.text())
        data = res.json()
        self.assertEqual(data["role_scope"], "super_admin")
        kpis = data["kpis"]
        self.assertEqual(kpis["total_jobs"]["value"], 2)
        self.assertEqual(kpis["active_jobs"]["value"], 2)
        self.assertEqual(kpis["total_candidates"]["value"], 3)
        self.assertEqual(kpis["shortlisted_candidates"]["value"], 3)
        self.assertGreaterEqual(kpis["candidates_in_interview"]["value"], 2)
        self.assertGreaterEqual(kpis["pending_approvals"]["value"], 1)
        # Without previous period data, delta_pct must remain None (never fabricated)
        self.assertIsNone(kpis["total_candidates"]["delta_pct"])
        self.assertIn("system_overview", data)

    def test_02_executive_dashboard_filtering(self):
        res = self.client.get(
            f"/api/dashboard/executive?job_master_id={self.jm2_id}",
            headers=self.hr_headers,
        )
        self.assertEqual(res.status_code, 200, res.text())
        data = res.json()
        self.assertEqual(data["role_scope"], "admin")
        self.assertNotIn("system_overview", data)
        self.assertEqual(data["kpis"]["total_candidates"]["value"], 1)
        self.assertEqual(data["kpis"]["total_jobs"]["value"], 1)

        res_q = self.client.get("/api/dashboard/executive?q=Bob", headers=self.hr_headers)
        self.assertEqual(res_q.status_code, 200)
        self.assertEqual(res_q.json()["kpis"]["total_candidates"]["value"], 1)

    def test_03_interviewer_dashboard_strict_scope(self):
        res = self.client.get("/api/dashboard/executive", headers=self.int1_headers)
        self.assertEqual(res.status_code, 200, res.text())
        data = res.json()
        self.assertEqual(data["role_scope"], "interviewer")
        self.assertEqual(set(data["kpis"].keys()), {
            "my_assigned_interviews",
            "upcoming_interviews",
            "pending_feedback",
            "completed_interviews",
        })
        self.assertEqual(data["kpis"]["my_assigned_interviews"], 1)
        self.assertNotIn("system_overview", data)

    def test_04_and_05_funnel_counts_and_multijob_separation(self):
        res = self.client.get("/api/analytics/recruitment", headers=self.hr_headers)
        self.assertEqual(res.status_code, 200, res.text())
        data = res.json()
        funnel = {s["stage_key"]: s for s in data["funnel"]}
        # Alice applied to both Job 1 and Job 2 + Bob applied to Job 1 -> 3 distinct applications
        self.assertEqual(funnel["application_received"]["count"], 3)
        self.assertEqual(funnel["shortlisted"]["count"], 3)
        self.assertEqual(funnel["interview_scheduled"]["count"], 2)
        self.assertEqual(funnel["interview_completed"]["count"], 1)

    def test_06_funnel_stage_drill_down(self):
        res = self.client.get("/api/analytics/funnel/shortlisted/candidates", headers=self.hr_headers)
        self.assertEqual(res.status_code, 200, res.text())
        cands = res.json()["candidates"]
        self.assertEqual(len(cands), 3)

    def test_07_interview_analytics_non_ranked(self):
        res = self.client.get("/api/analytics/recruitment", headers=self.hr_headers)
        self.assertEqual(res.status_code, 200)
        ia = res.json()["interview_analytics"]
        self.assertEqual(ia["total_scheduled"], 2)
        self.assertEqual(ia["completed"], 1)
        self.assertEqual(ia["upcoming"], 1)
        workload = ia["interviewer_workload"]
        # Sorted alphabetically by interviewer_name, never ranked by score/pass rate
        names = [w["interviewer_name"] for w in workload]
        self.assertEqual(names, sorted(names, key=str.lower))
        for w in workload:
            self.assertNotIn("pass_rate", w)
            self.assertNotIn("rank", w)

    def test_08_hiring_performance_distinction(self):
        res = self.client.get("/api/analytics/recruitment", headers=self.hr_headers)
        self.assertEqual(res.status_code, 200)
        hp = res.json()["hiring_performance"]
        self.assertIsNone(hp["hired_confirmed_count"])
        self.assertIsNone(hp["offer_sent_count"])
        self.assertIsNone(hp["joined_count"])
        self.assertIn("not enabled", hp["stage_note"].lower())
        self.assertEqual(len(hp["job_wise_progress"]), 2)

    def test_09_and_10_candidate_timeline_order_job_filter_and_interviewer_scoping(self):
        res_desc = self.client.get(
            f"/api/candidates/{self.cand_alice_j1_id}/timeline?sort=desc",
            headers=self.hr_headers,
        )
        self.assertEqual(res_desc.status_code, 200, res_desc.text())
        ev_desc = res_desc.json()["events"]
        self.assertGreaterEqual(len(ev_desc), 4)
        self.assertTrue(all("occurred_at_utc" in e and "source" in e for e in ev_desc))

        res_asc = self.client.get(
            f"/api/candidates/{self.cand_alice_j1_id}/timeline?sort=asc",
            headers=self.hr_headers,
        )
        self.assertEqual(res_asc.status_code, 200)
        ev_asc = res_asc.json()["events"]
        self.assertEqual(len(ev_asc), len(ev_desc))
        self.assertEqual(ev_asc[0]["id"], ev_desc[-1]["id"])

        # Add an HR-only confidential timeline entry -> interviewer must NOT see it
        conn = db_module.get_db_connection()
        cur = conn.cursor()
        audit_svc.append_timeline_event_tx(
            cur,
            candidate_id=self.cand_alice_j1_id,
            job_master_id=self.jm1_id,
            job_title_snapshot="Staff Backend Engineer",
            event_type="internal_email_sent",
            event_title="Internal HR Compensation Note",
            description="Confidential HR-only discussion",
            source="User",
            actor_user_id=self.hr_uid,
            actor_name="HR Manager",
        )
        conn.commit()
        conn.close()

        int_tl = self.client.get(
            f"/api/candidates/{self.cand_alice_j1_id}/timeline?job_master_id={self.jm1_id}",
            headers=self.int1_headers,
        )
        self.assertEqual(int_tl.status_code, 200, int_tl.text())
        titles = [e["event_title"] for e in int_tl.json()["events"]]
        self.assertNotIn("Internal HR Compensation Note", titles)

    def test_11_audit_log_capture_across_modules(self):
        res = self.client.get("/api/audit-logs?page_size=100", headers=self.super_headers)
        self.assertEqual(res.status_code, 200, res.text())
        logs = res.json()["logs"]
        actions = {l["action"] for l in logs}
        categories = {l["category"] for l in logs}
        self.assertIn("job_created", actions)
        self.assertIn("workflow_created", actions)
        self.assertIn("candidate_shortlisted", actions)
        self.assertIn("feedback_submitted", actions)
        self.assertIn("notification_settings_changed", actions)
        self.assertIn("Job Management", categories)
        self.assertIn("Workflow / Interview", categories)
        self.assertIn("Settings", categories)

    def test_12_unauthorized_access_logged_as_security(self):
        denied = self.client.get("/api/audit-logs", headers=self.int1_headers)
        self.assertEqual(denied.status_code, 403)
        logs = self.client.get(
            "/api/audit-logs?category=Security&action=unauthorized_access_blocked",
            headers=self.super_headers,
        ).json()["logs"]
        self.assertGreaterEqual(len(logs), 1)

    def test_13_audit_log_append_only_api_and_sqlite_triggers(self):
        logs = self.client.get("/api/audit-logs?page_size=5", headers=self.super_headers).json()["logs"]
        self.assertTrue(len(logs) >= 1)
        aid = logs[0]["id"]

        self.assertEqual(
            self.client.put(f"/api/audit-logs/{aid}", headers=self.super_headers, json={"summary": "hack"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(f"/api/audit-logs/{aid}", headers=self.super_headers, json={"summary": "hack"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.delete(f"/api/audit-logs/{aid}", headers=self.super_headers).status_code,
            403,
        )

        # Direct SQLite UPDATE/DELETE must abort via BEFORE UPDATE / BEFORE DELETE triggers
        conn = db_module.get_db_connection()
        with self.assertRaises(sqlite3.DatabaseError):
            conn.execute("UPDATE audit_logs SET summary = 'tampered' WHERE id = ?", (aid,))
        with self.assertRaises(sqlite3.DatabaseError):
            conn.execute("DELETE FROM audit_logs WHERE id = ?", (aid,))
        conn.close()

    def test_14_sensitive_data_excluded_from_audit_logs(self):
        conn = db_module.get_db_connection()
        cur = conn.cursor()
        audit_svc.append_audit_log_tx(
            cur,
            category="Settings",
            action="secret_check",
            entity_type="system_config",
            entity_id=1,
            actor_user_id=self.super_uid,
            actor_name="Super Admin",
            reason="Checked credential scrubbing",
            new_value={
                "api_key": "sk-secret-value-12345",
                "access_token": "tok-should-not-leak",
                "resume_text": "very long raw resume body",
                "safe_field": "kept_ok",
            },
        )
        conn.commit()
        conn.close()

        res = self.client.get("/api/audit-logs?action=secret_check", headers=self.super_headers)
        self.assertEqual(res.status_code, 200)
        entry = res.json()["logs"][0]
        raw_json = json.dumps(entry)
        self.assertNotIn("sk-secret-value-12345", raw_json)
        self.assertNotIn("tok-should-not-leak", raw_json)
        self.assertNotIn("very long raw resume body", raw_json)
        self.assertIn("[REDACTED]", raw_json)

    def test_15_csv_report_exports_and_permissions(self):
        for rtype in (
            "recruitment_overview",
            "candidate_pipeline",
            "job_wise_recruitment",
            "interview_performance",
            "pending_approvals",
            "hiring_decisions",
        ):
            r = self.client.get(f"/api/reports/export?report_type={rtype}", headers=self.hr_headers)
            self.assertEqual(r.status_code, 200, f"{rtype}: {r.text()}")
            self.assertIn("text/csv", r.headers.get("content-type", ""))
            rows = list(csv.reader(io.StringIO(r.text())))
            min_rows = 1 if rtype == "hiring_decisions" else 2
            self.assertGreaterEqual(len(rows), min_rows, rtype)

        tl_r = self.client.get(
            f"/api/reports/export?report_type=candidate_timeline&candidate_id={self.cand_alice_j1_id}",
            headers=self.hr_headers,
        )
        self.assertEqual(tl_r.status_code, 200, tl_r.text())

        # Audit CSV restricted to view_audit_logs (Super Admin yes, HR no)
        self.assertEqual(
            self.client.get("/api/reports/export?report_type=audit_logs", headers=self.hr_headers).status_code,
            403,
        )
        sa_audit = self.client.get(
            "/api/reports/export?report_type=audit_logs", headers=self.super_headers
        )
        self.assertEqual(sa_audit.status_code, 200, sa_audit.text())

    def test_16_empty_state_handling(self):
        # Future date filter yields clean zeros without crashing
        dash = self.client.get(
            "/api/dashboard/executive?start_date=2099-01-01&end_date=2099-01-31",
            headers=self.hr_headers,
        )
        self.assertEqual(dash.status_code, 200, dash.text())
        self.assertEqual(dash.json()["kpis"]["total_candidates"]["value"], 0)

        an = self.client.get(
            "/api/analytics/recruitment?start_date=2099-01-01&end_date=2099-01-31",
            headers=self.hr_headers,
        )
        self.assertEqual(an.status_code, 200, an.text())
        self.assertEqual(an.json()["interview_analytics"]["completion_rate_pct"], 0.0)

    def test_17_access_control_isolation(self):
        # Interviewer blocked from analytics, funnel drill-down, audit logs, reports
        for url in (
            "/api/analytics/recruitment",
            "/api/analytics/funnel/shortlisted/candidates",
            "/api/audit-logs",
            "/api/reports/export?report_type=recruitment_overview",
        ):
            self.assertEqual(self.client.get(url, headers=self.int1_headers).status_code, 403, url)

        # HR Admin allowed on analytics & executive dashboard, blocked on audit logs
        self.assertEqual(
            self.client.get("/api/analytics/recruitment", headers=self.hr_headers).status_code,
            200,
        )
        self.assertEqual(
            self.client.get("/api/audit-logs", headers=self.hr_headers).status_code,
            403,
        )


if __name__ == "__main__":
    unittest.main()
