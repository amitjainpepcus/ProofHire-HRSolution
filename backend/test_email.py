"""
test_email.py - Part 11 Email Communication (Development Mode – MockEmailProvider) tests.

Covers all Section 10 test scenarios:
  1. Candidate shortlisted -> Simulated email in Outbox (+ Application Received)
  2. Interview scheduled -> Simulated invitation in Outbox
  3. Interview rescheduled -> Simulated updated email record generated
  4. Interview cancelled -> Simulated cancellation email record generated
  5. Feedback reminder -> Simulated reminder in Outbox
  6. Final selection -> selection email Draft generated (+ Additional Interview notice)
  7. HR manually prepares email -> saved as Draft, previewed, Simulated, and Cancelled
  8. Unauthorized users cannot access Email Settings (HR/Interviewer -> 403) or Outbox/Templates (Interviewer -> 403)
  9. No external email sent in Development Mode (never 'Sent' or 'Delivered', Production mode locked)
 10. Email templates CRUD + variable preview + Hiring Assistant prepare_email_draft confirmation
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
            boundary = "----ProofHireEmailBoundary11"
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
                "client": ("127.0.0.1", 51911),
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
    public_jwk["kid"] = "email-test-kid"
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


class TestEmailCommunicationDevelopmentMode(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "email_test.db")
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

            for h in (cls.super_headers, cls.hr_headers, cls.int1_headers):
                assert cls.client.get("/api/auth/me", headers=h).status_code == 200

            users = cls.client.get("/api/users", headers=cls.super_headers).json()["users"]
            by_email = {u["email"]: u["id"] for u in users}
            cls.client.request("PATCH", f"/api/users/{by_email['hr@proofhire.test']}/role", headers=cls.super_headers, json_body={"role": "admin"})

            cls.jm_id = cls.client.post(
                "/api/jobs",
                headers=cls.hr_headers,
                json={
                    "job_title": "Lead Platform Engineer",
                    "department": "Core",
                    "job_description": "Design distributed backend systems in Python.",
                    "required_skills": ["Python", "SQL", "Docker"],
                },
            ).json()["job"]["id"]

            wf = cls.client.post(
                "/api/workflows",
                headers=cls.hr_headers,
                json={
                    "name": "Platform Loop",
                    "job_master_id": cls.jm_id,
                    "status": "active",
                    "rounds": [
                        {
                            "sequence_order": 1,
                            "round_name": "System Design Round",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 45,
                            "allow_multiple_interviewers": False,
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "parallel",
                                "approval_requirement": "all",
                                "approver_user_ids": ["sub-super"],
                            },
                        },
                        {
                            "sequence_order": 2,
                            "round_name": "Final Culture Round",
                            "interview_type": "Final Management Round",
                            "duration_minutes": 45,
                            "allow_multiple_interviewers": False,
                            "approval_required": False,
                        },
                    ],
                },
            )
            assert wf.status_code == 201, wf.content

            pdf = _make_pdf_bytes("Casey Morgan\ncasey.morgan@example.com\n9 years Python SQL Docker experience.")
            res = cls.client.post(
                "/api/resumes/upload",
                headers=cls.hr_headers,
                data={"job_master_id": str(cls.jm_id), "job_title": "Lead Platform Engineer", "job_description": "Python SQL"},
                files=[("files", ("casey_morgan.pdf", pdf, "application/pdf"))],
            )
            assert res.status_code == 201, res.content
            cand_obj = res.json()["candidates"][0]
            cls.cand_id = cand_obj["id"]
            cls.job_id = cand_obj.get("job_id") or cand_obj.get("jobId") or cls.jm_id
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
            headers={"kid": "email-test-kid"},
        )

    def test_01_rbac_and_settings_development_mode_guardrails(self):
        # Super Admin can inspect settings and verify Production Mode is locked
        s = self.client.get("/api/email/settings", headers=self.super_headers)
        self.assertEqual(s.status_code, 200)
        self.assertEqual(s.json()["settings"]["mode"], "development")
        self.assertIn("not configured", s.json()["settings"]["status_message"].lower())

        # Attempt to enable production mode without configured provider fails cleanly
        prod_try = self.client.put("/api/email/settings", headers=self.super_headers, json={"mode": "production"})
        self.assertEqual(prod_try.status_code, 400)
        self.assertIn("not configured", prod_try.json()["detail"].lower())

        test_cfg = self.client.post("/api/email/settings/test", headers=self.super_headers)
        self.assertEqual(test_cfg.status_code, 200)
        self.assertTrue(test_cfg.json()["development_simulation_ready"])
        self.assertFalse(test_cfg.json()["production_ready"])
        self.assertFalse(test_cfg.json()["external_delivery_enabled"])

        # HR Admin blocked from Super Admin settings (403), Interviewer blocked from all email routes (403)
        self.assertEqual(self.client.get("/api/email/settings", headers=self.hr_headers).status_code, 403)
        self.assertEqual(self.client.put("/api/email/settings", headers=self.hr_headers, json={"from_name": "X"}).status_code, 403)
        self.assertEqual(self.client.get("/api/email/settings", headers=self.int1_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/email/templates", headers=self.int1_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/email/outbox", headers=self.int1_headers).status_code, 403)

    def test_02_templates_preview_and_automation_rules(self):
        tpls = self.client.get("/api/email/templates", headers=self.hr_headers).json()["templates"]
        self.assertGreaterEqual(len(tpls), 12)
        tpl_names = {t["name"] for t in tpls}
        for required_name in (
            "Application Received",
            "Candidate Shortlisted",
            "Interview Invitation",
            "Interview Rescheduled",
            "Interview Cancelled",
            "Interview Reminder",
            "Feedback Reminder",
            "Additional Interview Required",
            "Candidate Selected",
            "Candidate Rejected",
            "Talent Pool",
            "Internal HR Notification",
        ):
            self.assertIn(required_name, tpl_names)

        # Create custom template, preview with sample data, toggle active/inactive
        created = self.client.post(
            "/api/email/templates",
            headers=self.hr_headers,
            json={
                "name": "Custom Followup",
                "category": "Candidate",
                "subject_template": "Checking in: {{candidate_name}} for {{job_title}}",
                "body_template": "Hi {{candidate_name}}, from {{company_name}}.",
            },
        )
        self.assertEqual(created.status_code, 201)
        tid = created.json()["template"]["id"]

        prev = self.client.post(
            "/api/email/templates/preview",
            headers=self.hr_headers,
            json={
                "subject_template": "Checking in: {{candidate_name}} for {{job_title}}",
                "body_template": "Hi {{candidate_name}}, interview at {{company_name}}.",
                "candidate_id": self.cand_id,
            },
        )
        self.assertEqual(prev.status_code, 200)
        self.assertIn("Casey Morgan", prev.json()["subject"])
        self.assertEqual(prev.json()["mode"], "development")

        toggled = self.client.post(f"/api/email/templates/{tid}/toggle", headers=self.hr_headers, json={"is_active": False})
        self.assertEqual(toggled.status_code, 200)
        self.assertFalse(toggled.json()["template"]["is_active"])

        rules = self.client.get("/api/email/automation-rules", headers=self.hr_headers).json()["rules"]
        self.assertGreaterEqual(len(rules), 11)

    def test_03_workflow_automation_shortlist_schedule_reschedule_cancel_feedback_final(self):
        # 1. Application received already generated on upload
        outbox_init = self.client.get(f"/api/email/outbox?candidate_id={self.cand_id}", headers=self.hr_headers).json()["emails"]
        self.assertTrue(any(e["template_key"] == "application_received" and e["status"] == "Simulated" for e in outbox_init))

        # 2. Shortlist candidate -> Simulated email in Outbox
        sl = self.client.post(
            "/api/shortlists",
            headers=self.hr_headers,
            json={"candidate_id": self.cand_id, "job_id": self.job_id, "status": "Shortlisted", "notes": "Top score"},
        )
        self.assertEqual(sl.status_code, 201)
        outbox_sl = self.client.get(f"/api/email/outbox?candidate_id={self.cand_id}", headers=self.hr_headers).json()["emails"]
        self.assertTrue(any(e["template_key"] == "candidate_shortlisted" and e["status"] == "Simulated" for e in outbox_sl))

        # Initialize interview process
        proc = self.client.post(f"/api/candidates/{self.cand_id}/interview-process", headers=self.hr_headers, json={})
        self.assertEqual(proc.status_code, 201)
        procs = self.client.get("/api/interviews/assignments", headers=self.hr_headers).json()["processes"]
        rounds = next(p for p in procs if p["candidate_id"] == self.cand_id)["rounds"]
        r1_id, r2_id = rounds[0]["id"], rounds[1]["id"]

        # 3. Assign & Schedule Round 1 -> Interview Invitation Simulated in Outbox
        self.client.post(f"/api/interviews/rounds/{r1_id}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int1"]})
        d1 = (datetime.now(timezone.utc) + timedelta(days=2)).strftime("%Y-%m-%d")
        sched = self.client.post(
            f"/api/interviews/rounds/{r1_id}/schedule",
            headers=self.hr_headers,
            json={"interview_date": d1, "start_time": "10:00", "end_time": "10:45", "timezone": "UTC", "interview_mode": "Online", "meeting_location": "https://meet.example.com/1"},
        )
        self.assertEqual(sched.status_code, 200)
        outbox_iv = self.client.get(f"/api/email/outbox?candidate_id={self.cand_id}", headers=self.hr_headers).json()["emails"]
        self.assertTrue(any(e["template_key"] == "interview_invitation" and e["status"] == "Simulated" for e in outbox_iv))

        # 4. Reschedule Round 1 -> Interview Rescheduled Simulated in Outbox
        d2 = (datetime.now(timezone.utc) + timedelta(days=3)).strftime("%Y-%m-%d")
        resched = self.client.post(
            f"/api/interviews/rounds/{r1_id}/reschedule",
            headers=self.hr_headers,
            json={"interview_date": d2, "start_time": "15:00", "end_time": "15:45", "timezone": "UTC", "reason": "Panelist conflict"},
        )
        self.assertEqual(resched.status_code, 200)
        outbox_rs = self.client.get(f"/api/email/outbox?candidate_id={self.cand_id}", headers=self.hr_headers).json()["emails"]
        self.assertTrue(any(e["template_key"] == "interview_rescheduled" and e["status"] == "Simulated" for e in outbox_rs))

        # 5. Cancel Round 2 -> Interview Cancelled Simulated in Outbox
        self.client.post(f"/api/interviews/rounds/{r2_id}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int1"]})
        self.client.post(
            f"/api/interviews/rounds/{r2_id}/schedule",
            headers=self.hr_headers,
            json={"interview_date": d2, "start_time": "17:00", "end_time": "17:45", "timezone": "UTC", "interview_mode": "Phone", "meeting_location": "+1-555-0101"},
        )
        canc = self.client.post(f"/api/interviews/rounds/{r2_id}/cancel", headers=self.hr_headers, json={"reason": "Skipped after panel decision"})
        self.assertEqual(canc.status_code, 200)
        outbox_ca = self.client.get(f"/api/email/outbox?candidate_id={self.cand_id}", headers=self.hr_headers).json()["emails"]
        self.assertTrue(any(e["template_key"] == "interview_cancelled" and e["status"] == "Simulated" for e in outbox_ca))

        # 6. Feedback reminder due -> Feedback Reminder Simulated in Outbox
        conn = sqlite3.connect(self.db_path)
        old_ts = (datetime.now(timezone.utc) - timedelta(hours=20)).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute("UPDATE candidate_interview_rounds SET status = 'Completed', completed_at = ? WHERE id = ?", (old_ts, r1_id))
        conn.commit()
        conn.close()
        notif_engine.run_reminder_and_escalation_cycle(actor_user_id="scheduler")
        outbox_fb = self.client.get(f"/api/email/outbox?candidate_id={self.cand_id}", headers=self.hr_headers).json()["emails"]
        self.assertTrue(any(e["template_key"] == "feedback_reminder" and e["status"] == "Simulated" for e in outbox_fb))

        # Complete feedback + approve -> Final Selection -> Draft selection email generated!
        fb = self.client.post(
            f"/api/interviews/rounds/{r1_id}/feedback/submit",
            headers=self.int1_headers,
            json={"overall_rating": 5, "key_strengths": "Excellent systems knowledge", "decision": "Pass"},
        )
        self.assertEqual(fb.status_code, 200)
        fid = fb.json()["my_feedback"]["id"]
        self.assertEqual(self.client.post(f"/api/approvals/{fid}/approve", headers=self.super_headers, json={"comment": "Strong pass"}).status_code, 200)

        dec = self.client.post(
            f"/api/final-review/{self.cand_id}/decision",
            headers=self.super_headers,
            json={"decision_type": "Select / Hire", "reason": "Strong architecture loop", "comment": "Approved for hire"},
        )
        self.assertEqual(dec.status_code, 200, dec.content)
        outbox_final = self.client.get(f"/api/email/outbox?candidate_id={self.cand_id}", headers=self.hr_headers).json()["emails"]
        sel_emails = [e for e in outbox_final if e["template_key"] == "candidate_selected"]
        self.assertGreaterEqual(len(sel_emails), 1)
        self.assertEqual(sel_emails[0]["status"], "Draft")

        # Verify NO status is ever Sent or Delivered
        for em in outbox_final:
            self.assertNotIn(em["status"], ("Sent", "Delivered"))
            self.assertEqual(em["provider_mode"], "development")

    def test_04_manual_composer_and_hiring_assistant_email_draft_confirmation(self):
        # Manual composer saves Draft, previews, simulates, and cancels Queued
        draft = self.client.post(
            "/api/email/outbox",
            headers=self.hr_headers,
            json={
                "action": "draft",
                "recipient_email": "casey.morgan@example.com",
                "recipient_name": "Casey Morgan",
                "subject": "Manual Onboarding Prep",
                "body_text": "Hello Casey, preparing onboarding notes.",
                "template_key": "internal_hr_notification",
                "candidate_id": self.cand_id,
            },
        )
        self.assertEqual(draft.status_code, 201)
        did = draft.json()["email"]["id"]
        self.assertEqual(draft.json()["email"]["status"], "Draft")

        sim = self.client.post(f"/api/email/outbox/{did}/simulate", headers=self.hr_headers)
        self.assertEqual(sim.status_code, 200)
        self.assertEqual(sim.json()["email"]["status"], "Simulated")
        self.assertGreaterEqual(len(sim.json()["email"]["history"]), 2)

        queued = self.client.post(
            "/api/email/outbox",
            headers=self.hr_headers,
            json={
                "action": "queue",
                "recipient_email": "casey.morgan@example.com",
                "subject": "Queue Test",
                "body_text": "Will cancel cleanly.",
                "candidate_id": self.cand_id,
            },
        )
        qid = queued.json()["email"]["id"]
        canc = self.client.post(f"/api/email/outbox/{qid}/cancel", headers=self.hr_headers, json={"reason": "No longer needed"})
        self.assertEqual(canc.status_code, 200)
        self.assertEqual(canc.json()["email"]["status"], "Cancelled")

        # Assistant prepare_email_draft requires confirmation BEFORE creating record
        before_cnt = self.client.get("/api/email/outbox", headers=self.hr_headers).json()["counts"]["total"]
        prep = self.client.post(
            "/api/assistant/actions/prepare",
            headers=self.hr_headers,
            json={
                "action_type": "prepare_email_draft",
                "candidate_id": self.cand_id,
                "payload": {"suggested_template_key": "candidate_selected"},
            },
        )
        self.assertEqual(prep.status_code, 201, prep.content)
        aid = prep.json()["action"]["id"]
        # Count unchanged until human confirmation!
        mid_cnt = self.client.get("/api/email/outbox", headers=self.hr_headers).json()["counts"]["total"]
        self.assertEqual(mid_cnt, before_cnt)

        conf = self.client.post(
            f"/api/assistant/actions/{aid}/confirm",
            headers=self.hr_headers,
            json={"override_payload": {"template_key": "candidate_selected", "action": "draft"}},
        )
        self.assertEqual(conf.status_code, 200, conf.content)
        self.assertIn("Development Mode", conf.json()["action"]["execution_result"])
        after_cnt = self.client.get("/api/email/outbox", headers=self.hr_headers).json()["counts"]["total"]
        self.assertEqual(after_cnt, before_cnt + 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
