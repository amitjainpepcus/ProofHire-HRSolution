"""
test_scheduling.py - Comprehensive Part 4 Interview Assignment & Scheduling tests for ProofHire.

Covers all Section 13 test cases:
  - Assign single interviewer & enforce single-interviewer constraint
  - Assign multiple interviewers when workflow round allows it
  - Reassign / change interviewer with mandatory reason
  - Schedule a 30-minute interview (requires assigned interviewer, manual meeting URL/location, duration override)
  - Schedule multiple non-overlapping rounds
  - Detect interviewer time conflicts (including cross-timezone UTC overlap)
  - Detect candidate time conflicts across rounds/interviewers
  - Reschedule interview and preserve previous schedule in audit history
  - Cancel interview with mandatory reason and free booked time slot
  - Verify full scheduling history & audit trail
  - Verify Interviewer sees only assigned interviews (`GET /api/my-interviews` & `403` on unassigned/admin routes)
  - Verify HR/Super Admin can view/filter all schedules (`GET /api/interviews/assignments`)
  - Verify in-app notifications & read/read-all
  - Verify timezone validation and UTC computation (`Asia/Kolkata` vs `UTC` overlap)
  - Verify existing workflow versions remain untouched across scheduling and workflow edits
"""

import asyncio
import json
import os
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
            boundary = "----ProofHireSchedulingBoundary7MA4"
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


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "sched-test-kid"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, {"keys": [public_jwk]}


class TestInterviewScheduling(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "scheduling_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://sched-mock.supabase.co"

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
            cls.int1_headers = {"Authorization": f"Bearer {cls._make_token('sub-int-1', 'int1@proofhire.test', 'Panelist One')}"}
            cls.int2_headers = {"Authorization": f"Bearer {cls._make_token('sub-int-2', 'int2@proofhire.test', 'Panelist Two')}"}

            assert cls.client.get("/api/auth/me", headers=cls.super_headers).status_code == 200
            for mail, name, role in (
                ("hr@proofhire.test", "HR Admin", "admin"),
                ("int1@proofhire.test", "Panelist One", "interviewer"),
                ("int2@proofhire.test", "Panelist Two", "interviewer"),
            ):
                assert cls.client.post(
                    "/api/users",
                    headers=cls.super_headers,
                    json={"email": mail, "full_name": name, "role": role, "is_active": True},
                ).status_code == 201

            assert cls.client.get("/api/auth/me", headers=cls.admin_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int1_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int2_headers).status_code == 200

            # Job Master & Active 3-Round Workflow (Round 1 single interviewer, Round 2 multi-interviewer allowed, Round 3 final)
            jm = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={"job_title": "Backend Engineer", "job_description": "Python FastAPI systems", "required_skills": ["Python", "FastAPI"]},
            )
            assert jm.status_code == 201
            cls.jm_id = jm.json()["job"]["id"]

            wf = cls.client.post(
                "/api/workflows",
                headers=cls.admin_headers,
                json={
                    "name": "Backend Hiring Pipeline",
                    "description": "3-round structured loop",
                    "job_master_id": cls.jm_id,
                    "status": "active",
                    "rounds": [
                        {
                            "round_name": "HR Screening",
                            "interview_type": "HR Screening",
                            "duration_minutes": 45,
                            "allow_multiple_interviewers": False,
                            "interviewer_instructions": "Assess communication & role motivation.",
                        },
                        {
                            "round_name": "Technical Panel",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 60,
                            "allow_multiple_interviewers": True,
                            "min_passing_criteria": "Solid SQL & API architecture",
                            "interviewer_instructions": "Probe database transactions.",
                        },
                        {
                            "round_name": "Final Round",
                            "interview_type": "Final Management Round",
                            "duration_minutes": 45,
                            "allow_multiple_interviewers": False,
                        },
                    ],
                },
            )
            assert wf.status_code == 201, wf.content
            cls.wf_id = wf.json()["workflow"]["id"]

            # Upload 2 candidates
            up = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Backend Engineer",
                    "job_description": "Python FastAPI systems",
                    "job_master_id": str(cls.jm_id),
                },
                files=[
                    ("files", ("alice_b.pdf", cls._make_pdf("Alice Backend\nalice@example.com\n6 years Python FastAPI"), "application/pdf")),
                    ("files", ("bob_b.pdf", cls._make_pdf("Bob Backend\nbob@example.com\n5 years Python Django"), "application/pdf")),
                ],
            )
            assert up.status_code == 201
            cls.job_id = up.json()["job"]["id"]
            cls.cand_a = up.json()["candidates"][0]["id"]
            cls.cand_b = up.json()["candidates"][1]["id"]

            # Shortlist & initiate processes for both
            for cid in (cls.cand_a, cls.cand_b):
                sl = cls.client.post(
                    "/api/shortlists",
                    headers=cls.admin_headers,
                    json={"candidate_id": cid, "job_id": cls.job_id, "status": "Shortlisted"},
                )
                assert sl.status_code == 201
                proc = cls.client.post(
                    f"/api/candidates/{cid}/interview-process",
                    headers=cls.admin_headers,
                    json={"shortlist_id": sl.json()["shortlist"]["id"]},
                )
                assert proc.status_code == 201

            data = cls.client.get("/api/interviews/assignments", headers=cls.admin_headers).json()
            proc_a = next(p for p in data["processes"] if p["candidate_id"] == cls.cand_a)
            proc_b = next(p for p in data["processes"] if p["candidate_id"] == cls.cand_b)
            cls.a_r1, cls.a_r2, cls.a_r3 = [r["id"] for r in proc_a["rounds"]]
            cls.b_r1, cls.b_r2, cls.b_r3 = [r["id"] for r in proc_b["rounds"]]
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
        return jwt.encode(payload, cls.private_key, algorithm="RS256", headers={"kid": "sched-test-kid"})

    @classmethod
    def _make_pdf(cls, text: str) -> bytes:
        doc = fitz.open()
        page = doc.new_page()
        page.insert_textbox(fitz.Rect(50, 50, 550, 750), text, fontsize=11)
        data = doc.tobytes()
        doc.close()
        return data

    def test_01_rbac_and_initial_statuses(self):
        # Unauth -> 401
        self.assertEqual(self.client.get("/api/interviews/assignments").status_code, 401)
        self.assertEqual(self.client.get("/api/my-interviews").status_code, 401)
        self.assertEqual(self.client.get("/api/notifications").status_code, 401)

        # Interviewer blocked from admin scheduling routes (403)
        self.assertEqual(self.client.get("/api/interviews/assignments", headers=self.int1_headers).status_code, 403)
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{self.a_r1}/assign",
                headers=self.int1_headers,
                json={"interviewer_user_ids": ["sub-int-1"]},
            ).status_code,
            403,
        )

        # Scheduling before assigning interviewer must fail with 400
        no_iv = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-15",
                "start_time": "10:00",
                "duration_minutes": 30,
                "timezone": "Asia/Kolkata",
                "interview_mode": "Online",
                "meeting_location": "https://meet.google.com/abc-defg-hij",
            },
        )
        self.assertEqual(no_iv.status_code, 400)

    def test_02_single_and_multi_interviewer_assignment_and_30min_schedule(self):
        # Single-interviewer round rejects > 1 interviewer (400)
        too_many = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/assign",
            headers=self.admin_headers,
            json={"interviewer_user_ids": ["sub-int-1", "sub-int-2"]},
        )
        self.assertEqual(too_many.status_code, 400)

        # Assign Panelist One to a_r1 -> status becomes 'Assigned'
        ok_single = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/assign",
            headers=self.admin_headers,
            json={"interviewer_user_ids": ["sub-int-1"]},
        )
        self.assertEqual(ok_single.status_code, 200, ok_single.content)
        self.assertEqual(ok_single.json()["round"]["status"], "Assigned")
        self.assertEqual(len(ok_single.json()["round"]["interviewers"]), 1)

        # Assign multiple interviewers (Panelist One + Two) to a_r2 (allow_multiple_interviewers=True)
        ok_multi = self.client.post(
            f"/api/interviews/rounds/{self.a_r2}/assign",
            headers=self.admin_headers,
            json={"interviewer_user_ids": ["sub-int-1", "sub-int-2"]},
        )
        self.assertEqual(ok_multi.status_code, 200, ok_multi.content)
        self.assertEqual(len(ok_multi.json()["round"]["interviewers"]), 2)

        # Schedule a 30-minute Online interview on a_r1 in Asia/Kolkata (10:00–10:30 IST = 04:30–05:00 UTC)
        sched1 = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-15",
                "start_time": "10:00",
                "duration_minutes": 30,
                "timezone": "Asia/Kolkata",
                "interview_mode": "Online",
                "meeting_location": "https://meet.google.com/round-one",
                "additional_instructions": "Verify FastAPI projects",
            },
        )
        self.assertEqual(sched1.status_code, 200, sched1.content)
        r1_data = sched1.json()["round"]
        self.assertEqual(r1_data["status"], "Scheduled")
        self.assertEqual(r1_data["duration_minutes"], 30)
        self.assertEqual(r1_data["end_time"], "10:30")
        self.assertEqual(r1_data["start_utc"], "2026-12-15T04:30:00Z")
        self.assertEqual(r1_data["end_utc"], "2026-12-15T05:00:00Z")

        # Duplicate initial schedule call on already-scheduled round fails (400)
        dup_sched = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-16",
                "start_time": "11:00",
                "duration_minutes": 30,
                "timezone": "UTC",
                "interview_mode": "Online",
                "meeting_location": "https://meet.google.com/dup",
            },
        )
        self.assertEqual(dup_sched.status_code, 400)

        # Schedule a_r2 on a later day (In-person) cleanly
        sched2 = self.client.post(
            f"/api/interviews/rounds/{self.a_r2}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-16",
                "start_time": "14:00",
                "duration_minutes": 60,
                "timezone": "Asia/Kolkata",
                "interview_mode": "In-person",
                "meeting_location": "Bengaluru HQ, Room 4B",
            },
        )
        self.assertEqual(sched2.status_code, 200)
        self.assertEqual(sched2.json()["round"]["interview_mode"], "In-person")

    def test_03_interviewer_and_candidate_conflict_detection_across_timezones(self):
        # Assign Panelist One to b_r1 (Candidate B)
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{self.b_r1}/assign",
                headers=self.admin_headers,
                json={"interviewer_user_ids": ["sub-int-1"]},
            ).status_code,
            200,
        )

        # Try scheduling b_r1 at 04:45–05:15 UTC (= 10:15–10:45 IST), overlapping a_r1 (04:30–05:00 UTC)
        check_res = self.client.post(
            f"/api/interviews/rounds/{self.b_r1}/check-conflicts",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-15",
                "start_time": "04:45",
                "duration_minutes": 30,
                "timezone": "UTC",
            },
        )
        self.assertEqual(check_res.status_code, 200)
        self.assertTrue(check_res.json()["has_conflicts"])
        self.assertEqual(len(check_res.json()["interviewer_conflicts"]), 1)

        conflict_sched = self.client.post(
            f"/api/interviews/rounds/{self.b_r1}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-15",
                "start_time": "04:45",
                "duration_minutes": 30,
                "timezone": "UTC",
                "interview_mode": "Telephone",
                "meeting_location": "Call +91-9999999999",
            },
        )
        self.assertEqual(conflict_sched.status_code, 409)

        # Back-to-back non-overlapping slot 10:30–11:00 IST (= 05:00–05:30 UTC) succeeds!
        ok_b2b = self.client.post(
            f"/api/interviews/rounds/{self.b_r1}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-15",
                "start_time": "10:30",
                "duration_minutes": 30,
                "timezone": "Asia/Kolkata",
                "interview_mode": "Telephone",
                "meeting_location": "Call +91-9999999999",
            },
        )
        self.assertEqual(ok_b2b.status_code, 200, ok_b2b.content)

        # Candidate time conflict: assign DIFFERENT interviewer (Panelist Two) to Candidate A's Round 3 (a_r3)
        # and try booking 2026-12-15 10:15 IST -> overlaps Candidate A's Round 1 (10:00–10:30 IST) -> 409 Conflict!
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{self.a_r3}/assign",
                headers=self.admin_headers,
                json={"interviewer_user_ids": ["sub-int-2"]},
            ).status_code,
            200,
        )
        cand_conflict = self.client.post(
            f"/api/interviews/rounds/{self.a_r3}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-15",
                "start_time": "10:15",
                "duration_minutes": 30,
                "timezone": "Asia/Kolkata",
                "interview_mode": "Online",
                "meeting_location": "https://meet.google.com/conflict-cand",
            },
        )
        self.assertEqual(cand_conflict.status_code, 409)
        self.assertIn("candidate conflict", cand_conflict.json()["detail"].lower())

        # Invalid timezone rejected with 400
        bad_tz = self.client.post(
            f"/api/interviews/rounds/{self.a_r3}/schedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-17",
                "start_time": "10:00",
                "duration_minutes": 30,
                "timezone": "Invalid/Zone_XYZ",
                "interview_mode": "Online",
                "meeting_location": "https://meet.google.com/tz",
            },
        )
        self.assertEqual(bad_tz.status_code, 400)

    def test_04_reschedule_reassign_cancel_history_and_notifications(self):
        # Reschedule a_r1 from 2026-12-15 10:00 IST to 2026-12-18 11:00 IST (45m)
        resched = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/reschedule",
            headers=self.admin_headers,
            json={
                "interview_date": "2026-12-18",
                "start_time": "11:00",
                "duration_minutes": 45,
                "timezone": "Asia/Kolkata",
                "reason": "Candidate requested slot move",
            },
        )
        self.assertEqual(resched.status_code, 200, resched.content)
        r1_after = resched.json()["round"]
        self.assertEqual(r1_after["status"], "Rescheduled")
        self.assertEqual(r1_after["interview_date"], "2026-12-18")
        self.assertEqual(r1_after["end_time"], "11:45")

        # Verify original schedule preserved in history
        hist = self.client.get(f"/api/interviews/rounds/{self.a_r1}/history", headers=self.admin_headers).json()["history"]
        resched_entry = next(h for h in hist if h["action"] == "rescheduled")
        self.assertEqual(resched_entry["previous_date"], "2026-12-15")
        self.assertEqual(resched_entry["previous_start_time"], "10:00")
        self.assertEqual(resched_entry["new_date"], "2026-12-18")

        # Reassigning interviewer requires reason (400 if empty)
        no_reason_reassign = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/assign",
            headers=self.admin_headers,
            json={"interviewer_user_ids": ["sub-int-2"], "reason": ""},
        )
        self.assertEqual(no_reason_reassign.status_code, 400)

        # Valid reassignment from Panelist One -> Panelist Two
        ok_reassign = self.client.post(
            f"/api/interviews/rounds/{self.a_r1}/assign",
            headers=self.admin_headers,
            json={"interviewer_user_ids": ["sub-int-2"], "reason": "Switching to availability coverage"},
        )
        self.assertEqual(ok_reassign.status_code, 200)

        # Cancelling requires non-empty reason (422 if blank)
        blank_cancel = self.client.post(
            f"/api/interviews/rounds/{self.b_r1}/cancel",
            headers=self.admin_headers,
            json={"reason": "   "},
        )
        self.assertEqual(blank_cancel.status_code, 422)

        ok_cancel = self.client.post(
            f"/api/interviews/rounds/{self.b_r1}/cancel",
            headers=self.admin_headers,
            json={"reason": "Panelist emergency"},
        )
        self.assertEqual(ok_cancel.status_code, 200)
        self.assertEqual(ok_cancel.json()["round"]["status"], "Cancelled")
        self.assertEqual(ok_cancel.json()["round"]["cancellation_reason"], "Panelist emergency")

        # Verify all actions recorded in history & preserved after cancel
        b_hist = self.client.get(f"/api/interviews/rounds/{self.b_r1}/history", headers=self.admin_headers).json()["history"]
        self.assertIn("cancelled", [h["action"] for h in b_hist])
        self.assertIn("scheduled", [h["action"] for h in b_hist])

        # Verify In-App Notifications exist for Panelist Two & HR Admin and mark-read works
        n_res = self.client.get("/api/notifications", headers=self.int2_headers)
        self.assertEqual(n_res.status_code, 200)
        events = {n["event_type"] for n in n_res.json()["notifications"]}
        self.assertIn("interviewer_changed", events)
        self.assertGreater(n_res.json()["unread_count"], 0)

        first_id = n_res.json()["notifications"][0]["id"]
        mark_one = self.client.post(f"/api/notifications/{first_id}/read", headers=self.int2_headers)
        self.assertEqual(mark_one.status_code, 200)
        mark_all = self.client.post("/api/notifications/read-all", headers=self.int2_headers)
        self.assertEqual(mark_all.status_code, 200)
        self.assertEqual(mark_all.json()["unread_count"], 0)

    def test_05_interviewer_scoped_my_interviews_and_workflow_version_integrity(self):
        # Panelist One is assigned to a_r2 and b_r1 (NOT a_r1 anymore after reassignment, and NOT b_r2)
        my_int1 = self.client.get("/api/my-interviews", headers=self.int1_headers)
        self.assertEqual(my_int1.status_code, 200)
        my_ids1 = {r["id"] for r in my_int1.json()["interviews"]}
        self.assertIn(self.a_r2, my_ids1)
        self.assertNotIn(self.a_r1, my_ids1)
        self.assertNotIn(self.b_r2, my_ids1)

        # Panelist Two CAN view details for a_r1 (reassigned to them), CANNOT view details for b_r1 (not theirs -> 403)
        self.assertEqual(
            self.client.get(f"/api/interviews/rounds/{self.a_r1}", headers=self.int2_headers).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(f"/api/interviews/rounds/{self.b_r1}", headers=self.int2_headers).status_code,
            403,
        )

        # Edit workflow to v2 and verify existing candidate processes remain on v1 untouched!
        edit_wf = self.client.put(
            f"/api/workflows/{self.wf_id}",
            headers=self.admin_headers,
            json={
                "name": "Backend Hiring Pipeline V2",
                "job_master_id": self.jm_id,
                "status": "active",
                "change_note": "Added 4th round for future candidates",
                "rounds": [
                    {"round_name": "HR Screening", "interview_type": "HR Screening", "duration_minutes": 30},
                    {"round_name": "Coding", "interview_type": "Coding / Practical Assessment", "duration_minutes": 60},
                    {"round_name": "Technical", "interview_type": "Technical Interview", "duration_minutes": 60},
                    {"round_name": "Final", "interview_type": "Final Management Round", "duration_minutes": 45},
                ],
            },
        )
        self.assertEqual(edit_wf.status_code, 200)
        self.assertEqual(edit_wf.json()["workflow"]["current_version_number"], 2)

        assignments_after = self.client.get("/api/interviews/assignments?status=Rescheduled", headers=self.admin_headers).json()
        self.assertEqual(len(assignments_after["processes"]), 1)
        self.assertEqual(assignments_after["processes"][0]["workflow_version_number"], 1)
        self.assertEqual(assignments_after["processes"][0]["total_rounds"], 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
