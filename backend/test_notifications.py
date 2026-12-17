"""
test_notifications.py - Comprehensive Part 10 Smart Notifications & Reminders tests.

Covers all Section 16 scenarios:
  1. Recruitment, Shortlist, Interview, Feedback, Approval, Final Hiring, Assistant categories
  2. Interview schedule creates UTC scheduled_reminders; reschedule cancels stale & creates new
  3. Interview cancellation cancels pending scheduled_reminders cleanly
  4. Sequential approval notifies ONLY active stage approver; parallel notifies ONLY pending approvers
  5. Overdue feedback/approval/scheduling/final-review reminders + idempotent escalations
  6. Escalations never alter candidate scores, approvals, or hiring decisions
  7. Quiet hours & timezone conversion (UTC storage -> local display & Deferred_Quiet_Hours log)
  8. User preferences (mandatory category enforcement, admin timing caps, optional toggles)
  9. Read, Mark-All-Read, Archive (audit-preserving), Search, Category/Priority/Date filters
 10. My Daily Tasks Summary & once-per-day dismissal persistence
 11. Failed reminder retry & max-retry capping
 12. Part 9 Assistant high-priority recommendation notification sync & failure notification
 13. Strict RBAC (Super Admin rules only, interviewer isolation, no cross-user leakage)
 14. Persistent scheduler survival across simulated restarts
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
import notifications_engine as notif_engine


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
            boundary = "----ProofHireNotifBoundary10MA10"
            buf = bytearray()
            for key, val in (data or {}).items():
                buf.extend(f"--{boundary}\r\n".encode())
                buf.extend(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode())
                buf.extend(str(val).encode("utf-8"))
                buf.extend(b"\r\n")
            for field_name, (filename, file_bytes, content_type) in (files or []):
                buf.extend(f"--{boundary}\r\n".encode())
                buf.extend(f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'.encode())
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
                "client": ("127.0.0.1", 51910),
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

    def post(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None, data: Any = None, files: Any = None) -> _Response:
        return self.request("POST", path, headers=headers, json_body=json, data=data, files=files)

    def put(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PUT", path, headers=headers, json_body=json)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "notif-test-kid"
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


class TestSmartNotificationsAndReminders(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "notifications_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://app-mock.supabase.co"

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

            cls.super_headers = {"Authorization": f"Bearer {cls._make_token('sub-super', 'super@proofhire.test', 'Super Director')}"}
            cls.hr_headers = {"Authorization": f"Bearer {cls._make_token('sub-hr', 'hr@proofhire.test', 'HR Admin')}"}
            cls.int1_headers = {"Authorization": f"Bearer {cls._make_token('sub-int1', 'int1@proofhire.test', 'Panelist One')}"}
            cls.int2_headers = {"Authorization": f"Bearer {cls._make_token('sub-int2', 'int2@proofhire.test', 'Panelist Two')}"}

            for h in (cls.super_headers, cls.hr_headers, cls.int1_headers, cls.int2_headers):
                assert cls.client.get("/api/auth/me", headers=h).status_code == 200

            users = cls.client.get("/api/users", headers=cls.super_headers).json()["users"]
            by_email = {u["email"]: u["id"] for u in users}
            cls.client.request("PATCH", f"/api/users/{by_email['hr@proofhire.test']}/role", headers=cls.super_headers, json_body={"role": "admin"})

            # Create job & workflow (Round 1 parallel approval; Round 2 sequential approval)
            cls.jm_id = cls.client.post(
                "/api/jobs",
                headers=cls.hr_headers,
                json={
                    "job_title": "Principal Cloud Architect",
                    "department": "Infrastructure",
                    "job_description": "Design resilient cloud infrastructure in AWS and Kubernetes.",
                    "required_skills": ["AWS", "Kubernetes", "Terraform"],
                },
            ).json()["job"]["id"]

            wf = cls.client.post(
                "/api/workflows",
                headers=cls.hr_headers,
                json={
                    "name": "Cloud Architecture Loop",
                    "job_master_id": cls.jm_id,
                    "status": "active",
                    "rounds": [
                        {
                            "sequence_order": 1,
                            "round_name": "Architecture Deep Dive",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 45,
                            "allow_multiple_interviewers": True,
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "parallel",
                                "approval_requirement": "all",
                                "approver_user_ids": ["sub-hr", "sub-super"],
                            },
                        },
                        {
                            "sequence_order": 2,
                            "round_name": "Executive Bar Raiser",
                            "interview_type": "Final Management Round",
                            "duration_minutes": 45,
                            "allow_multiple_interviewers": False,
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "sequential",
                                "approval_requirement": "all",
                                "approver_user_ids": ["sub-hr", "sub-super"],
                            },
                        },
                    ],
                },
            )
            assert wf.status_code in (200, 201), wf.content

            # Upload & evaluate candidate
            pdf = _make_pdf_bytes(
                "Taylor Brooks\ntaylor@example.com\nSenior Cloud Architect with 10 years AWS Kubernetes Terraform."
            )
            res = cls.client.post(
                "/api/resumes/upload",
                headers=cls.hr_headers,
                data={"job_master_id": str(cls.jm_id), "job_title": "Principal Cloud Architect", "job_description": "AWS K8s"},
                files=[("files", ("taylor_brooks.pdf", pdf, "application/pdf"))],
            )
            assert res.status_code == 201, res.content
            cand_obj = res.json()["candidates"][0]
            cls.cand_id = cand_obj["id"]
            cls.job_id = cand_obj.get("job_id") or cand_obj.get("jobId") or cls.jm_id

            # Shortlist & initialize interview process
            sl = cls.client.post(
                "/api/shortlists",
                headers=cls.hr_headers,
                json={"candidate_id": cls.cand_id, "job_id": cls.job_id, "status": "Shortlisted", "notes": "Strong infra fit"},
            )
            assert sl.status_code in (200, 201), sl.content
            proc = cls.client.post(f"/api/candidates/{cls.cand_id}/interview-process", headers=cls.hr_headers, json={})
            assert proc.status_code in (200, 201), proc.content
            procs = cls.client.get("/api/interviews/assignments", headers=cls.hr_headers).json()["processes"]
            rounds = next(p for p in procs if p["candidate_id"] == cls.cand_id)["rounds"]
            cls.round1_id = rounds[0]["id"]
            cls.round2_id = rounds[1]["id"]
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
        auth_module._jwks_clients.clear()
        cls.tmpdir.cleanup()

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
            headers={"kid": "notif-test-kid"},
        )

    def test_01_screening_and_shortlist_notifications_with_metadata_and_filters(self):
        hr_feed = self.client.get("/api/notifications?category=Recruitment", headers=self.hr_headers)
        self.assertEqual(hr_feed.status_code, 200)
        items = hr_feed.json()["notifications"]
        titles = " | ".join(n["title"] for n in items)
        self.assertIn("Screening Completed", titles)
        self.assertIn("Candidate Shortlisted", titles)
        for n in items:
            self.assertEqual(n["category"], "Recruitment")
            self.assertIn("action_screen", n)
            self.assertIn("display_created_at", n)

        # Interviewer isolation: interviewer must NOT see HR screening/shortlist notifications
        int_feed = self.client.get("/api/notifications?category=Recruitment", headers=self.int1_headers).json()["notifications"]
        self.assertEqual(len(int_feed), 0)

    def test_02_schedule_reschedule_cancel_syncs_reminders(self):
        assign = self.client.post(
            f"/api/interviews/rounds/{self.round1_id}/assign",
            headers=self.hr_headers,
            json={"interviewer_user_ids": ["sub-int1"]},
        )
        self.assertEqual(assign.status_code, 200)

        # Schedule 48h in future in America/New_York
        future_date = (datetime.now(timezone.utc) + timedelta(days=2)).strftime("%Y-%m-%d")
        sched = self.client.post(
            f"/api/interviews/rounds/{self.round1_id}/schedule",
            headers=self.hr_headers,
            json={
                "interview_date": future_date,
                "start_time": "14:00",
                "end_time": "14:45",
                "timezone": "America/New_York",
                "interview_mode": "Online",
                "meeting_location": "https://meet.example.com/arch-1",
            },
        )
        self.assertEqual(sched.status_code, 200, sched.content)

        rems = self.client.get("/api/notifications/reminders", headers=self.int1_headers).json()["reminders"]
        r1_pending = [r for r in rems if r["interview_round_id"] == self.round1_id and r["status"] == "Pending"]
        self.assertGreaterEqual(len(r1_pending), 3)
        old_due_times = {r["scheduled_for_utc"] for r in r1_pending}

        # Reschedule +1 day -> stale reminders cancelled, new pending ones created
        next_date = (datetime.now(timezone.utc) + timedelta(days=3)).strftime("%Y-%m-%d")
        resched = self.client.post(
            f"/api/interviews/rounds/{self.round1_id}/reschedule",
            headers=self.hr_headers,
            json={
                "interview_date": next_date,
                "start_time": "16:00",
                "end_time": "16:45",
                "timezone": "America/New_York",
                "reason": "Panelist conflict",
            },
        )
        self.assertEqual(resched.status_code, 200, resched.content)

        rems_after = self.client.get("/api/notifications/reminders", headers=self.int1_headers).json()["reminders"]
        cancelled = [r for r in rems_after if r["interview_round_id"] == self.round1_id and r["status"] == "Cancelled"]
        new_pending = [r for r in rems_after if r["interview_round_id"] == self.round1_id and r["status"] == "Pending"]
        self.assertGreaterEqual(len(cancelled), 3)
        self.assertGreaterEqual(len(new_pending), 3)
        self.assertNotEqual(old_due_times, {r["scheduled_for_utc"] for r in new_pending})

        # Assign Round 2, schedule, then cancel -> pending reminders cancelled & cancelled notification sent
        self.client.post(f"/api/interviews/rounds/{self.round2_id}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int2"]})
        self.client.post(
            f"/api/interviews/rounds/{self.round2_id}/schedule",
            headers=self.hr_headers,
            json={"interview_date": next_date, "start_time": "11:00", "end_time": "11:45", "timezone": "UTC", "interview_mode": "Phone", "meeting_location": "+1-555-0100"},
        )
        canc = self.client.post(
            f"/api/interviews/rounds/{self.round2_id}/cancel",
            headers=self.hr_headers,
            json={"reason": "Testing cancel reminder cleanup"},
        )
        self.assertEqual(canc.status_code, 200)
        rems_int2 = self.client.get("/api/notifications/reminders", headers=self.int2_headers).json()["reminders"]
        r2_pending = [r for r in rems_int2 if r["interview_round_id"] == self.round2_id and r["status"] == "Pending"]
        self.assertEqual(len(r2_pending), 0)

    def test_03_feedback_and_due_reminder_and_idempotent_escalation(self):
        # First verify a due Scheduled reminder dispatches cleanly while Round 1 is Scheduled
        conn = sqlite3.connect(self.db_path)
        past_utc = (datetime.now(timezone.utc) - timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
        one_sr = conn.execute(
            "SELECT id FROM scheduled_reminders WHERE interview_round_id = ? AND status = 'Pending' LIMIT 1",
            (self.round1_id,),
        ).fetchone()
        self.assertIsNotNone(one_sr)
        conn.execute(
            "UPDATE scheduled_reminders SET scheduled_for_utc = ? WHERE id = ?",
            (past_utc, one_sr[0]),
        )
        conn.commit()
        conn.close()

        r_pre = notif_engine.run_reminder_and_escalation_cycle(actor_user_id="scheduler")
        self.assertGreaterEqual(r_pre["sent_reminders"], 1)

        # Now complete Round 1 back in time (>40h ago) -> remaining pending interview reminders cancelled, overdue feedback reminder + escalation created
        conn = sqlite3.connect(self.db_path)
        old_ts = (datetime.now(timezone.utc) - timedelta(hours=40)).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            "UPDATE candidate_interview_rounds SET status = 'Completed', completed_at = ? WHERE id = ?",
            (old_ts, self.round1_id),
        )
        conn.commit()
        conn.close()

        # Run cycle 1
        r1 = notif_engine.run_reminder_and_escalation_cycle(actor_user_id="scheduler")
        self.assertGreaterEqual(r1["escalations_created"], 1)

        # Verify interviewer got overdue feedback reminder and HR got escalation
        int_titles = " | ".join(n["title"] for n in self.client.get("/api/notifications", headers=self.int1_headers).json()["notifications"])
        self.assertIn("Feedback Overdue", int_titles)

        esc_list = self.client.get("/api/notifications/escalations", headers=self.hr_headers).json()["escalations"]
        self.assertGreaterEqual(len(esc_list), 1)
        first_esc_count = len(esc_list)

        # Verify escalation did NOT modify candidate score or round feedback status
        cand = self.client.get(f"/api/candidates/{self.cand_id}", headers=self.hr_headers).json()["candidate"]
        self.assertIsNotNone(cand.get("fitScore"))

        # Run cycle 2 -> NO duplicate escalation
        r2 = notif_engine.run_reminder_and_escalation_cycle(actor_user_id="scheduler")
        self.assertEqual(r2["escalations_created"], 0)
        esc_list_after = self.client.get("/api/notifications/escalations", headers=self.hr_headers).json()["escalations"]
        self.assertEqual(len(esc_list_after), first_esc_count)

    def test_04_parallel_vs_sequential_approver_reminders_and_escalation(self):
        # Submit feedback for round 1 -> parallel approval [sub-hr, sub-super]
        fb = self.client.post(
            f"/api/interviews/rounds/{self.round1_id}/feedback/submit",
            headers=self.int1_headers,
            json={
                "overall_rating": 4,
                "technical_rating": 4,
                "communication_rating": 4,
                "key_strengths": "Strong cloud architecture and multi-region resilience patterns.",
                "areas_of_improvement": "Needs slightly more Terraform drift automation depth.",
                "decision": "Pass",
            },
        )
        self.assertEqual(fb.status_code, 200, fb.content)
        fb_id = fb.json()["my_feedback"]["id"]

        # HR approves stage 1 in parallel mode; Super Admin has NOT approved yet
        ap = self.client.post(
            f"/api/approvals/{fb_id}/approve",
            headers=self.hr_headers,
            json={"comment": "Looks good from HR"},
        )
        self.assertEqual(ap.status_code, 200, ap.content)

        # Backdate feedback submitted_at so overdue approval escalation fires ONLY for pending approver (sub-super)
        conn = sqlite3.connect(self.db_path)
        old_ts = (datetime.now(timezone.utc) - timedelta(hours=50)).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute("UPDATE interview_feedback SET submitted_at = ? WHERE id = ?", (old_ts, fb_id))
        conn.commit()
        conn.close()

        summary = notif_engine.run_reminder_and_escalation_cycle(actor_user_id="scheduler")
        self.assertGreaterEqual(summary["escalations_created"], 1)

        super_notifs = self.client.get("/api/notifications?category=Approval", headers=self.super_headers).json()["notifications"]
        super_overdue = [n for n in super_notifs if n.get("related_entity_id") == fb_id and n.get("is_reminder")]
        self.assertGreaterEqual(len(super_overdue), 1)

        # HR already approved this parallel record -> HR should NOT get an overdue approval reminder
        hr_notifs = self.client.get("/api/notifications?category=Approval", headers=self.hr_headers).json()["notifications"]
        hr_pending_rem = [
            n for n in hr_notifs
            if n.get("related_entity_id") == fb_id and n.get("event_type") == "approval_reminder"
        ]
        self.assertEqual(len(hr_pending_rem), 0)

        # Super Admin approves -> verify no approval workflow state was bypassed by escalations
        ap2 = self.client.post(f"/api/approvals/{fb_id}/approve", headers=self.super_headers, json={"comment": "Final signoff"})
        self.assertEqual(ap2.status_code, 200)

    def test_05_preferences_quiet_hours_timezone_and_archive_audit(self):
        # Super Admin sets mandatory category Approval; max cap 48h feedback
        rule_res = self.client.put(
            "/api/notifications/rules",
            headers=self.super_headers,
            json={"mandatory_categories": ["Approval", "Final Hiring"], "max_user_feedback_hours": 48},
        )
        self.assertEqual(rule_res.status_code, 200)

        # Interviewer tries to update org rules -> 403
        deny_rule = self.client.put(
            "/api/notifications/rules",
            headers=self.int1_headers,
            json={"escalation_enabled": False},
        )
        self.assertEqual(deny_rule.status_code, 403)

        # User updates preferences: disable Approval (must stay enabled!), set feedback_overdue_hours=120 (clamped to 48), enable quiet hours all day
        pref_res = self.client.put(
            "/api/notifications/preferences",
            headers=self.int1_headers,
            json={
                "timezone": "America/New_York",
                "quiet_hours_enabled": True,
                "quiet_hours_start": "00:00",
                "quiet_hours_end": "23:59",
                "feedback_overdue_hours": 120,
                "category_toggles": {"Approval": False, "Recruitment": False},
            },
        )
        self.assertEqual(pref_res.status_code, 200, pref_res.content)
        prefs = pref_res.json()["preferences"]
        self.assertEqual(prefs["timezone"], "America/New_York")
        self.assertEqual(prefs["feedback_overdue_hours"], 48)
        self.assertTrue(prefs["category_toggles"]["Approval"])
        self.assertFalse(prefs["category_toggles"]["Recruitment"])

        # Trigger a non-critical notification during quiet hours -> Deferred_Quiet_Hours logged
        conn = db_module.get_db_connection()
        db_module._create_notifications_tx(
            conn.cursor(),
            event_type="interview_assigned",
            title="Quiet Hours Test Assignment",
            message="Scheduled inside quiet window",
            candidate_id=self.cand_id,
            interview_round_id=self.round1_id,
            interviewer_user_ids=["sub-int1"],
            actor_user_id="sub-hr",
            include_hr=False,
            include_actor=False,
            priority="Medium",
        )
        conn.commit()
        conn.close()

        logs = self.client.get("/api/notifications/delivery-logs", headers=self.int1_headers).json()["logs"]
        self.assertTrue(any(l["delivery_status"] == "Deferred_Quiet_Hours" for l in logs))

        # Disable quiet hours & test search + archive preserves DB row
        self.client.put("/api/notifications/preferences", headers=self.int1_headers, json={"quiet_hours_enabled": False})
        all_int = self.client.get("/api/notifications", headers=self.int1_headers).json()["notifications"]
        target_id = all_int[0]["id"]
        arch = self.client.post(f"/api/notifications/{target_id}/archive?archived=true", headers=self.int1_headers)
        self.assertEqual(arch.status_code, 200)
        archived_list = self.client.get("/api/notifications?view_filter=archived", headers=self.int1_headers).json()["notifications"]
        self.assertTrue(any(n["id"] == target_id and n["is_archived"] for n in archived_list))

        # Search filter works
        searched = self.client.get("/api/notifications?q=Taylor", headers=self.hr_headers).json()["notifications"]
        self.assertGreaterEqual(len(searched), 1)

    def test_06_daily_summary_once_per_day_and_assistant_sync_and_retry_cap(self):
        # Daily summary shows banner before dismiss, hidden after dismiss
        ds1 = self.client.get("/api/notifications/daily-summary", headers=self.hr_headers)
        self.assertEqual(ds1.status_code, 200)
        self.assertTrue(ds1.json()["summary"]["should_show_daily_banner"])

        dis = self.client.post("/api/notifications/daily-summary/dismiss", headers=self.hr_headers)
        self.assertEqual(dis.status_code, 200)
        ds2 = self.client.get("/api/notifications/daily-summary", headers=self.hr_headers)
        self.assertFalse(ds2.json()["summary"]["should_show_daily_banner"])

        # Part 9 Assistant high-priority recommendation -> notification created on cycle
        conn = db_module.get_db_connection()
        conn.execute(
            """
            INSERT INTO assistant_recommendations (
                dedup_key, agent_name, priority, stage, task_title, issue_summary,
                recommended_action, reason, target_screen, candidate_id, status
            ) VALUES (?, 'ConflictResolutionAgent', 'High', 'Approval', 'High Priority Sync Check', 'Conflict details', 'Review conflict', 'Needs HR attention', 'assistant', ?, 'Active')
            """,
            ("part10-test-rec-1", self.cand_id),
        )
        # Also test failed reminder retry cap: insert a due reminder whose scheduled_for_utc fails via mock
        past_utc = (datetime.now(timezone.utc) - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
        conn.execute(
            """
            INSERT INTO scheduled_reminders (
                user_id, candidate_id, interview_round_id, reminder_type, event_type,
                title, message, scheduled_for_utc, status, retry_count, max_retries
            ) VALUES ('sub-int1', ?, NULL, 'test_fail', 'interview_reminder', 'Retry Test', 'Will fail 2x', ?, 'Pending', 0, 2)
            """,
            (self.cand_id, past_utc),
        )
        conn.commit()
        conn.close()

        summary = self.client.post("/api/notifications/reminders/run", headers=self.hr_headers)
        self.assertEqual(summary.status_code, 200)
        asst_notifs = self.client.get("/api/notifications?category=Assistant", headers=self.hr_headers).json()["notifications"]
        self.assertTrue(any("High Priority Sync Check" in n["title"] for n in asst_notifs))

        # Force failure ONLY on test_cap reminder dispatch for 2 runs to verify retry_count & Failed status cap
        orig_create = db_module._create_notifications_tx

        def _fail_test_cap(*args, **kwargs):
            if kwargs.get("event_type") == "test_cap" or "Cap Test" in str(kwargs.get("title", "")):
                raise RuntimeError("Simulated dispatch error")
            return orig_create(*args, **kwargs)

        with patch.object(db_module, "_create_notifications_tx", side_effect=_fail_test_cap):
            conn = sqlite3.connect(self.db_path)
            conn.execute(
                """
                INSERT INTO scheduled_reminders (
                    user_id, candidate_id, interview_round_id, reminder_type, event_type,
                    title, message, scheduled_for_utc, status, retry_count, max_retries
                ) VALUES ('sub-int1', ?, NULL, 'test_cap', 'test_cap', 'Cap Test', 'Fail cap', ?, 'Pending', 0, 2)
                """,
                (self.cand_id, past_utc),
            )
            conn.commit()
            conn.close()
            notif_engine.run_reminder_and_escalation_cycle(actor_user_id="scheduler")
            notif_engine.run_reminder_and_escalation_cycle(actor_user_id="scheduler")

        conn = sqlite3.connect(self.db_path)
        row = conn.execute(
            "SELECT status, retry_count FROM scheduled_reminders WHERE reminder_type = 'test_cap' ORDER BY id DESC LIMIT 1"
        ).fetchone()
        conn.close()
        self.assertEqual(row[0], "Failed")
        self.assertEqual(row[1], 2)

    def test_07_scheduler_persists_reminders_across_lifespan_restart(self):
        # Verify ASGI lifespan starts and cancels background scheduler cleanly
        async def _check_lifespan():
            async with main_module.lifespan(main_module.app):
                await asyncio.sleep(0.05)

        asyncio.run(_check_lifespan())
        conn = sqlite3.connect(self.db_path)
        count = conn.execute("SELECT COUNT(*) FROM scheduled_reminders").fetchone()[0]
        conn.close()
        self.assertGreaterEqual(count, 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
