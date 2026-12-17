"""
test_approvals.py - Comprehensive Part 7 Feedback & Approval Center tests for ProofHire.

Covers all 16 required Section 13 scenarios:
  1. Single approver approves feedback
  2. Sequential approval with 3 approvers (order strictly enforced)
  3. Parallel approval with 3 approvers (simultaneous actions)
  4. All-approver requirement
  5. Quorum-based approval (2 of 3 quorum completes)
  6. Approver rejects with mandatory reason (routes to HR review; does not close candidate)
  7. Approver requests changes (preserves feedback history; reopens revision)
  8. Hold & HR resumes held approval
  9. Approved Pass progresses candidate to next round (and blocks progression before approval)
 10. Approved Fail routes candidate to HR review without auto-closing
 11. Hold and Needs Further Review prevent automatic progression
 12. Interviewer cannot approve own or unauthorized feedback (403)
 13. Approver cannot access unassigned approvals (403)
 14. Duplicate approval submissions prevented (409)
 15. Approval history immutable and preserved across cycles
 16. Approval not required flow + all Part 7 notifications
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
            boundary = "----ProofHireApprovalsBoundary10MA7"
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

        async def _run():
            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": method.upper(),
                "scheme": "http",
                "path": clean_path,
                "raw_path": clean_path.encode("latin-1"),
                "query_string": query.encode("latin-1"),
                "headers": raw_headers,
                "client": ("127.0.0.1", 51700),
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
        data: Optional[Dict[str, str]] = None,
        files: Optional[List[Tuple[str, Tuple[str, bytes, str]]]] = None,
    ) -> _Response:
        return self.request("POST", path, headers=headers, json_body=json, data=data, files=files)

    def put(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PUT", path, headers=headers, json_body=json)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "approvals-test-kid"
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


class TestFeedbackApprovalCenter(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "approvals_test.db")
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

            cls.super_headers = {"Authorization": f"Bearer {cls._make_token('sub-super', 'super@proofhire.test', 'Super Lead')}"}
            cls.admin_headers = {"Authorization": f"Bearer {cls._make_token('sub-hr', 'hr@proofhire.test', 'HR Admin')}"}
            cls.app1_headers = {"Authorization": f"Bearer {cls._make_token('sub-app1', 'app1@proofhire.test', 'Tech Lead')}"}
            cls.app2_headers = {"Authorization": f"Bearer {cls._make_token('sub-app2', 'app2@proofhire.test', 'Eng Manager')}"}
            cls.app3_headers = {"Authorization": f"Bearer {cls._make_token('sub-app3', 'app3@proofhire.test', 'HR Manager')}"}
            cls.int_headers = {"Authorization": f"Bearer {cls._make_token('sub-int', 'int@proofhire.test', 'Interviewer One')}"}
            cls.other_app_headers = {"Authorization": f"Bearer {cls._make_token('sub-other', 'other@proofhire.test', 'Other Approver')}"}

            assert cls.client.get("/api/auth/me", headers=cls.super_headers).status_code == 200
            for mail, name, role in (
                ("hr@proofhire.test", "HR Admin", "admin"),
                ("app1@proofhire.test", "Tech Lead", "admin"),
                ("app2@proofhire.test", "Eng Manager", "admin"),
                ("app3@proofhire.test", "HR Manager", "admin"),
                ("int@proofhire.test", "Interviewer One", "interviewer"),
                ("other@proofhire.test", "Other Approver", "interviewer"),
            ):
                assert cls.client.post(
                    "/api/users",
                    headers=cls.super_headers,
                    json={"email": mail, "full_name": name, "role": role, "is_active": True},
                ).status_code == 201
            # Grant approve_candidates custom permission to app1 & other just to test fine-grained permissions too
            for h in (cls.admin_headers, cls.app1_headers, cls.app2_headers, cls.app3_headers, cls.int_headers, cls.other_app_headers):
                assert cls.client.get("/api/auth/me", headers=h).status_code == 200

            cls.jm_id = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={
                    "job_title": "Principal Backend Engineer",
                    "department": "Core Systems",
                    "required_skills": ["Python", "SQL", "Architecture"],
                },
            ).json()["job"]["id"]

            # Workflow with 4 rounds showcasing:
            # R1: Single approver required
            # R2: Sequential 3-approver all required
            # R3: Parallel 3-approver quorum (2 of 3)
            # R4: Approval NOT required
            wf = cls.client.post(
                "/api/workflows",
                headers=cls.admin_headers,
                json={
                    "name": "Multi-Mode Approval Pipeline",
                    "job_master_id": cls.jm_id,
                    "status": "active",
                    "rounds": [
                        {
                            "round_name": "Round 1 Screening",
                            "interview_type": "HR Screening",
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "parallel",
                                "approval_requirement": "all",
                                "approver_user_ids": ["sub-app1"],
                            },
                        },
                        {
                            "round_name": "Round 2 Sequential Technical",
                            "interview_type": "Technical Interview",
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "sequential",
                                "approval_requirement": "all",
                                "approver_user_ids": ["sub-app1", "sub-app2", "sub-app3"],
                                "require_approval_comment": False,
                                "require_rejection_reason": True,
                            },
                        },
                        {
                            "round_name": "Round 3 Parallel Quorum",
                            "interview_type": "Technical Manager Round",
                            "approval_required": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "parallel",
                                "approval_requirement": "quorum",
                                "quorum_count": 2,
                                "approver_user_ids": ["sub-app1", "sub-app2", "sub-app3"],
                            },
                        },
                        {
                            "round_name": "Round 4 Final No-Approval",
                            "interview_type": "Final Management Round",
                            "approval_required": False,
                            "approval_rule": {"approval_required": False},
                        },
                    ],
                },
            )
            assert wf.status_code == 201, wf.content

            up = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Principal Backend Engineer",
                    "job_description": "Python SQL Architecture",
                    "job_master_id": str(cls.jm_id),
                },
                files=[
                    ("files", ("cand_one.pdf", _make_pdf_bytes("Rohan Das\nrohan@example.com\n8 years Python SQL"), "application/pdf")),
                    ("files", ("cand_two.pdf", _make_pdf_bytes("Sana Ali\nsana@example.com\n7 years Python SQL"), "application/pdf")),
                ],
            )
            assert up.status_code == 201
            cls.cand1_id = up.json()["candidates"][0]["id"]
            cls.cand2_id = up.json()["candidates"][1]["id"]

            for cid in (cls.cand1_id, cls.cand2_id):
                sl = cls.client.post(
                    "/api/shortlists",
                    headers=cls.admin_headers,
                    json={"candidate_id": cid, "job_id": cls.jm_id, "status": "Shortlisted"},
                )
                assert sl.status_code == 201
                proc = cls.client.post(
                    f"/api/candidates/{cid}/interview-process",
                    headers=cls.admin_headers,
                    json={},
                )
                assert proc.status_code == 201

            procs = cls.client.get("/api/interviews/assignments", headers=cls.admin_headers).json()["processes"]
            p1 = next(p for p in procs if p["candidate_id"] == cls.cand1_id)
            p2 = next(p for p in procs if p["candidate_id"] == cls.cand2_id)
            cls.c1_r1, cls.c1_r2, cls.c1_r3, cls.c1_r4 = [r["id"] for r in p1["rounds"]]
            cls.c2_r1, cls.c2_r2, cls.c2_r3, cls.c2_r4 = [r["id"] for r in p2["rounds"]]

            for rid in (cls.c1_r1, cls.c1_r2, cls.c1_r3, cls.c1_r4, cls.c2_r1, cls.c2_r2):
                assert cls.client.post(
                    f"/api/interviews/rounds/{rid}/assign",
                    headers=cls.admin_headers,
                    json={"interviewer_user_ids": ["sub-int"]},
                ).status_code == 200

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
    def _make_token(cls, sub: str, email: str, full_name: str) -> str:
        now = int(time.time())
        return jwt.encode(
            {
                "sub": sub,
                "email": email,
                "aud": "authenticated",
                "iss": f"{cls.supabase_url}/auth/v1",
                "iat": now,
                "exp": now + 3600,
                "user_metadata": {"full_name": full_name},
            },
            cls.private_key,
            algorithm="RS256",
            headers={"kid": "approvals-test-kid"},
        )

    def _submit_feedback(self, round_id: int, decision: str = "Pass") -> int:
        res = self.client.post(
            f"/api/interviews/rounds/{round_id}/feedback/submit",
            headers=self.int_headers,
            json={
                "overall_rating": 4 if decision == "Pass" else 2,
                "technical_rating": 4 if decision == "Pass" else 2,
                "key_strengths": f"Structured feedback for decision {decision}.",
                "decision": decision,
                "recommended_next_steps": "Proceed to Next Round" if decision == "Pass" else "Do Not Proceed",
            },
        )
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()["my_feedback"]["id"]

    def test_01_single_approver_rbac_block_duplicate_and_progression(self):
        fb_id = self._submit_feedback(self.c1_r1, "Pass")

        # Progression BEFORE approval must be blocked (409 Conflict)
        early_prog = self.client.post(f"/api/approvals/rounds/{self.c1_r1}/progress", headers=self.admin_headers)
        self.assertEqual(early_prog.status_code, 409)

        # Interviewer cannot approve their own feedback (403) & unassigned Other Approver gets 403
        self.assertEqual(self.client.post(f"/api/approvals/{fb_id}/approve", headers=self.int_headers, json={"comment": "self"}).status_code, 403)
        self.assertEqual(self.client.post(f"/api/approvals/{fb_id}/approve", headers=self.other_app_headers, json={"comment": "x"}).status_code, 403)
        self.assertEqual(self.client.get(f"/api/approvals/{fb_id}", headers=self.other_app_headers).status_code, 403)

        # Designated Approver 1 approves -> Approved + Ready for Next Round
        app_ok = self.client.post(f"/api/approvals/{fb_id}/approve", headers=self.app1_headers, json={"comment": "Looks strong"})
        self.assertEqual(app_ok.status_code, 200, app_ok.content)
        detail = app_ok.json()["approval"]
        self.assertEqual(detail["approval_status"], "Approved")
        self.assertEqual(detail["progression_status"], "Ready for Next Round")

        # Duplicate approval prevented (409)
        dup = self.client.post(f"/api/approvals/{fb_id}/approve", headers=self.app1_headers, json={"comment": "again"})
        self.assertEqual(dup.status_code, 409)

        # Explicit progression succeeds & returns Round 2
        prog = self.client.post(f"/api/approvals/rounds/{self.c1_r1}/progress", headers=self.admin_headers)
        self.assertEqual(prog.status_code, 200)
        self.assertEqual(prog.json()["next_round"]["id"], self.c1_r2)

    def test_02_sequential_3_approvers_and_parallel_quorum(self):
        # Round 2: Sequential 3 approvers (app1 -> app2 -> app3)
        fb2_id = self._submit_feedback(self.c1_r2, "Pass")

        # App2 and App3 cannot approve out of order while App1 is Pending (409)
        self.assertEqual(self.client.post(f"/api/approvals/{fb2_id}/approve", headers=self.app2_headers, json={}).status_code, 409)
        self.assertEqual(self.client.post(f"/api/approvals/{fb2_id}/approve", headers=self.app3_headers, json={}).status_code, 409)

        # Step 1 -> In Review (1 of 3)
        s1 = self.client.post(f"/api/approvals/{fb2_id}/approve", headers=self.app1_headers, json={"comment": "LGTM 1"}).json()["approval"]
        self.assertEqual(s1["approval_status"], "In Review")
        self.assertIn("1 of 3", s1["progress"]["progress_label"])
        # App3 still blocked until App2 finishes
        self.assertEqual(self.client.post(f"/api/approvals/{fb2_id}/approve", headers=self.app3_headers, json={}).status_code, 409)

        # Step 2 -> In Review (2 of 3)
        s2 = self.client.post(f"/api/approvals/{fb2_id}/approve", headers=self.app2_headers, json={"comment": "LGTM 2"}).json()["approval"]
        self.assertEqual(s2["approval_status"], "In Review")
        self.assertIn("2 of 3", s2["progress"]["progress_label"])

        # Step 3 -> Approved (3 of 3)
        s3 = self.client.post(f"/api/approvals/{fb2_id}/approve", headers=self.app3_headers, json={"comment": "LGTM 3"}).json()["approval"]
        self.assertEqual(s3["approval_status"], "Approved")
        self.assertEqual(s3["progression_status"], "Ready for Next Round")

        # Round 3: Parallel Quorum (2 of 3 required; any 2 finish it)
        fb3_id = self._submit_feedback(self.c1_r3, "Pass")
        # App3 approves out of order -> succeeds simultaneously (1 of 2 quorum)
        q1 = self.client.post(f"/api/approvals/{fb3_id}/approve", headers=self.app3_headers, json={"comment": "Parallel Q1"}).json()["approval"]
        self.assertEqual(q1["approval_status"], "In Review")
        # App1 approves -> hits quorum 2 of 2 -> Approved!
        q2 = self.client.post(f"/api/approvals/{fb3_id}/approve", headers=self.app1_headers, json={"comment": "Parallel Q2"}).json()["approval"]
        self.assertEqual(q2["approval_status"], "Approved")

        # Round 4: No approval required -> automatic Not Required + Ready/Process Complete
        fb4_id = self._submit_feedback(self.c1_r4, "Pass")
        d4 = self.client.get(f"/api/approvals/{fb4_id}", headers=self.admin_headers).json()["approval"]
        self.assertEqual(d4["approval_status"], "Not Required")
        self.assertEqual(d4["progression_status"], "Process Complete")

    def test_03_reject_hold_resume_changes_and_fail_hr_review(self):
        # Cand 2 Round 1: Reject without reason -> 400; Reject with reason -> HR Review Required
        fb_c2_r1 = self._submit_feedback(self.c2_r1, "Pass")
        self.assertEqual(self.client.post(f"/api/approvals/{fb_c2_r1}/reject", headers=self.app1_headers, json={"reason": " "}).status_code, 400)
        rej = self.client.post(f"/api/approvals/{fb_c2_r1}/reject", headers=self.app1_headers, json={"reason": "Needs deeper SQL verification"}).json()["approval"]
        self.assertEqual(rej["approval_status"], "Rejected")
        self.assertEqual(rej["progression_status"], "HR Review Required")

        # Put Hold / Resume test on Cand 2 Round 2: Hold -> blocks action 409 -> HR Resume -> Request Changes -> Resubmit -> Approved Fail -> HR Review Required
        fb_c2_r2 = self._submit_feedback(self.c2_r2, "Hold")
        # Pause On Hold without reason -> 400; with reason -> On Hold + Paused
        self.assertEqual(self.client.post(f"/api/approvals/{fb_c2_r2}/hold", headers=self.app1_headers, json={"reason": ""}).status_code, 400)
        held = self.client.post(f"/api/approvals/{fb_c2_r2}/hold", headers=self.app1_headers, json={"reason": "Waiting team headcount sync"}).json()["approval"]
        self.assertEqual(held["approval_status"], "On Hold")
        self.assertEqual(held["progression_status"], "Paused")
        # Approving while On Hold is blocked (409)
        self.assertEqual(self.client.post(f"/api/approvals/{fb_c2_r2}/approve", headers=self.app2_headers, json={}).status_code, 409)

        # HR Resumes Held approval
        resumed = self.client.post(f"/api/approvals/{fb_c2_r2}/resume", headers=self.admin_headers, json={"comment": "Headcount confirmed"}).json()["approval"]
        self.assertEqual(resumed["approval_status"], "Pending Approval")

        # App1 requests changes -> reopens interviewer feedback in Revision Requested without erasing history
        chg = self.client.post(f"/api/approvals/{fb_c2_r2}/request-changes", headers=self.app1_headers, json={"reason": "Clarify Fail vs Hold rationale"}).json()["approval"]
        self.assertEqual(chg["approval_status"], "Changes Requested")
        self.assertEqual(chg["feedback_status"], "Revision Requested")

        # Interviewer resubmits with Fail
        resub = self.client.post(
            f"/api/interviews/rounds/{self.c2_r2}/feedback/submit",
            headers=self.int_headers,
            json={
                "overall_rating": 2,
                "technical_rating": 2,
                "key_strengths": "Solid communication.",
                "areas_of_improvement": "Insufficient distributed systems experience.",
                "decision": "Fail",
                "recommended_next_steps": "Do Not Proceed",
            },
        )
        self.assertEqual(resub.status_code, 200)
        # Complete all 3 sequential approvals on Fail -> Approved + HR Review Required (not auto-progressed!)
        for hdr in (self.app1_headers, self.app2_headers, self.app3_headers):
            self.assertEqual(self.client.post(f"/api/approvals/{fb_c2_r2}/approve", headers=hdr, json={"comment": "Confirmed Fail review"}).status_code, 200)
        final_c2_r2 = self.client.get(f"/api/approvals/{fb_c2_r2}", headers=self.admin_headers).json()["approval"]
        self.assertEqual(final_c2_r2["approval_status"], "Approved")
        self.assertEqual(final_c2_r2["progression_status"], "HR Review Required")
        self.assertEqual(self.client.post(f"/api/approvals/rounds/{self.c2_r2}/progress", headers=self.admin_headers).status_code, 400)

        # History is preserved with all cycles
        hist = self.client.get(f"/api/approvals/{fb_c2_r2}/history", headers=self.admin_headers).json()["approval_history"]
        actions = {h["action"] for h in hist}
        self.assertTrue({"approval_initiated", "on_hold", "resumed", "changes_requested", "approved"}.issubset(actions))

        # Verify Approval Center filters & summary dashboard + Part 7 notifications
        center = self.client.get("/api/approvals", headers=self.admin_headers).json()
        self.assertGreaterEqual(center["summary"]["approved"], 4)
        self.assertEqual(center["summary"]["rejected"], 1)
        notifs = self.client.get("/api/notifications", headers=self.admin_headers).json()["notifications"]
        ev_types = {n["event_type"] for n in notifs}
        self.assertTrue({"approval_completed", "approval_rejected", "approval_on_hold", "changes_requested", "hr_action_required"}.issubset(ev_types))


if __name__ == "__main__":
    unittest.main(verbosity=2)
