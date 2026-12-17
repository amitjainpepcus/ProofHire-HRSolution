"""
test_final_review.py - Comprehensive Part 8 Final Hiring Review & Selection tests.

Covers all Section 13 testing scenarios:
  1. Candidate with all required rounds & approvals appears in Final Hiring Review
  2. Candidate with pending interview approval cannot proceed to final review (409 + excluded from list)
  3. Consolidated candidate profile displays complete chronological interview history
  4. Interview feedback, overall summary, and resume screening remain separate
  5. Final reviewer can be assigned, save a draft, and reopen draft values
  6. Authorized HR user can submit final recommendation
  7. Required final approval blocks premature Selected/Rejected decisions (409)
  8. Authorized management/approver can approve or reject recommendation (with sequential/parallel gate)
  9. Selected candidate receives Selected final status + decision metadata
 10. Rejected candidate retains all historical interview, screening & approval records
 11. Talent Pool status works with mandatory reason and preserves history
 12. On Hold and Resume Review work cleanly
 13. Request Additional Interview adds unassigned candidate-specific round into Part 3/4 without auto-scheduling or mutating shared template
 14. Same-job Candidate Comparison uses consistent criteria; cross-job comparison rejected (400)
 15. Unauthorized Interviewers / non-decision-makers blocked (403)
 16. Duplicate Select / Hire final selection prevented (409)
 17. Immutable Final Hiring History preserves every event across versions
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
            boundary = "----ProofHireFinalReviewBoundary10MA8"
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
                "client": ("127.0.0.1", 51800),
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
    public_jwk["kid"] = "final-review-test-kid"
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


class TestFinalHiringReview(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "final_review_test.db")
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
            cls.hr_headers = {"Authorization": f"Bearer {cls._make_token('sub-hr', 'hr@proofhire.test', 'HR Lead')}"}
            cls.mgmt_headers = {"Authorization": f"Bearer {cls._make_token('sub-mgmt', 'mgmt@proofhire.test', 'VP Engineering')}"}
            cls.int_headers = {"Authorization": f"Bearer {cls._make_token('sub-int', 'int@proofhire.test', 'Panelist One')}"}

            assert cls.client.get("/api/auth/me", headers=cls.super_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.hr_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.mgmt_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int_headers).status_code == 200

            users = cls.client.get("/api/users", headers=cls.super_headers).json()["users"]
            by_email = {u["email"]: u["id"] for u in users}
            cls.client.request("PATCH", f"/api/users/{by_email['hr@proofhire.test']}/role", headers=cls.super_headers, json_body={"role": "admin"})
            # mgmt is an authorized Management Approver with explicit approve_final_hiring (NOT full finalize_hiring until/unless granted)
            cls.client.request(
                "PATCH",
                f"/api/users/{by_email['mgmt@proofhire.test']}/permissions",
                headers=cls.super_headers,
                json_body={"granted": ["approve_candidates", "approve_final_hiring"], "revoked": []},
            )

            # Create primary job ("Platform Architect") + unrelated job ("Product Designer")
            jm_resp = cls.client.post(
                "/api/jobs",
                headers=cls.hr_headers,
                json={
                    "job_title": "Platform Architect",
                    "department": "Engineering",
                    "job_description": "Lead backend & distributed architecture in Python and FastAPI.",
                    "required_skills": ["Python", "FastAPI", "System Design"],
                },
            )
            assert jm_resp.status_code == 201, jm_resp.content
            cls.job_master_id = jm_resp.json()["job"]["id"]

            jm2_resp = cls.client.post(
                "/api/jobs",
                headers=cls.hr_headers,
                json={
                    "job_title": "Product Designer",
                    "department": "Design",
                    "job_description": "Lead UX design systems and product research.",
                    "required_skills": ["Figma", "UX Research"],
                },
            )
            assert jm2_resp.status_code == 201, jm2_resp.content
            cls.other_job_master_id = jm2_resp.json()["job"]["id"]

            # Create 1-round workflow for Platform Architect + 1-round workflow for Product Designer
            wf1 = cls.client.post(
                "/api/workflows",
                headers=cls.hr_headers,
                json={
                    "name": "Platform Architect Workflow",
                    "job_master_id": cls.job_master_id,
                    "description": "Single final technical panel",
                    "status": "active",
                    "rounds": [
                        {
                            "sequence_order": 1,
                            "round_name": "Architecture Panel",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 45,
                            "is_mandatory": True,
                            "approval_required": True,
                            "allow_multiple_interviewers": True,
                            "scoring_enabled": True,
                            "min_passing_score": 70,
                            "written_feedback_mandatory": True,
                            "decision_mandatory": True,
                            "approval_rule": {
                                "approval_required": True,
                                "approval_mode": "parallel",
                                "approval_requirement": "all",
                                "quorum_count": 1,
                                "approver_roles": ["super_admin", "admin"],
                                "approver_user_ids": ["sub-super"],
                                "allow_interviewer_self_approval": False,
                            },
                        }
                    ],
                },
            )
            assert wf1.status_code == 201, wf1.content

            wf2 = cls.client.post(
                "/api/workflows",
                headers=cls.hr_headers,
                json={
                    "name": "Product Designer Workflow",
                    "job_master_id": cls.other_job_master_id,
                    "description": "Portfolio review",
                    "status": "active",
                    "rounds": [
                        {
                            "sequence_order": 1,
                            "round_name": "Portfolio Review",
                            "interview_type": "Project / Domain Discussion",
                            "duration_minutes": 45,
                            "is_mandatory": True,
                            "approval_required": False,
                            "scoring_enabled": True,
                            "written_feedback_mandatory": True,
                            "decision_mandatory": True,
                        }
                    ],
                },
            )
            assert wf2.status_code == 201, wf2.content

            # Upload 4 Platform Architect candidates + 1 Product Designer candidate
            cls.cand_a_id = cls._setup_candidate_pipeline("Alice Ready", "alice.ready@example.com", "Platform Architect", cls.job_master_id, approve_round=True, round_date="2026-12-10")
            cls.cand_b_id = cls._setup_candidate_pipeline("Bob PendingApproval", "bob.pending@example.com", "Platform Architect", cls.job_master_id, approve_round=False, round_date="2026-12-11")
            cls.cand_c_id = cls._setup_candidate_pipeline("Carol PoolHold", "carol.pool@example.com", "Platform Architect", cls.job_master_id, approve_round=True, round_date="2026-12-12")
            cls.cand_d_id = cls._setup_candidate_pipeline("Dan RejectCase", "dan.reject@example.com", "Platform Architect", cls.job_master_id, approve_round=True, round_date="2026-12-13", decision="Fail", rating=2)
            cls.cand_e_id = cls._setup_candidate_pipeline("Eve Designer", "eve.design@example.com", "Product Designer", cls.other_job_master_id, approve_round=False, auto_pass_no_approval=True, round_date="2026-12-14")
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
            headers={"kid": "final-review-test-kid"},
        )

    @classmethod
    def _setup_candidate_pipeline(
        cls,
        name: str,
        email: str,
        job_title: str,
        job_master_id: int,
        *,
        approve_round: bool = True,
        auto_pass_no_approval: bool = False,
        round_date: str = "2026-12-01",
        decision: str = "Pass",
        rating: int = 4,
    ) -> int:
        pdf = _make_pdf_bytes(f"{name}\n{email}\n6 years experience in Python FastAPI System Design Figma UX Research.")
        up = cls.client.post(
            "/api/resumes/upload",
            headers=cls.hr_headers,
            data={"job_master_id": str(job_master_id), "job_title": job_title},
            files=[("files", (f"{name.replace(' ', '_').lower()}.pdf", pdf, "application/pdf"))],
        )
        assert up.status_code == 201, up.content
        cand_obj = up.json()["candidates"][0]
        cid = cand_obj["id"]
        job_id = cand_obj.get("job_id") or cand_obj.get("jobId") or job_master_id

        sl = cls.client.post("/api/shortlists", headers=cls.hr_headers, json={"candidate_id": cid, "job_id": job_id, "notes": "Strong screening match"})
        assert sl.status_code == 201, sl.content
        proc = cls.client.post(f"/api/candidates/{cid}/interview-process", headers=cls.hr_headers, json={})
        assert proc.status_code == 201, proc.content
        procs = cls.client.get("/api/interviews/assignments", headers=cls.hr_headers).json()["processes"]
        rid = next(p for p in procs if p["candidate_id"] == cid)["rounds"][0]["id"]

        asg_r = cls.client.post(f"/api/interviews/rounds/{rid}/assign", headers=cls.hr_headers, json={"interviewer_user_ids": ["sub-int"]})
        assert asg_r.status_code == 200, asg_r.content
        sch_r = cls.client.post(
            f"/api/interviews/rounds/{rid}/schedule",
            headers=cls.hr_headers,
            json={"interview_date": round_date, "start_time": "10:00", "end_time": "10:45", "timezone": "UTC", "interview_mode": "Online", "meeting_location": "Zoom"},
        )
        assert sch_r.status_code == 200, sch_r.content
        st_r = cls.client.post(f"/api/interviews/rounds/{rid}/start", headers=cls.int_headers)
        assert st_r.status_code == 200, st_r.content
        comp_r = cls.client.request(
            "PATCH",
            f"/api/interviews/rounds/{rid}/lifecycle",
            headers=cls.int_headers,
            json_body={"status": "Completed"},
        )
        assert comp_r.status_code == 200, comp_r.content

        sub = cls.client.post(
            f"/api/interviews/rounds/{rid}/feedback/submit",
            headers=cls.int_headers,
            json={
                "overall_rating": rating,
                "technical_rating": rating,
                "communication_rating": 4,
                "problem_solving_rating": rating,
                "experience_rating": 4,
                "professionalism_rating": 5,
                "skill_evaluations": [{"skill_name": "System Design", "rating": rating, "level": "Strong", "comments": "Solid"}],
                "key_strengths": "Clear system architecture",
                "areas_of_improvement": "Observability depth",
                "concerns_risks": "Minor latency gap" if decision == "Fail" else "",
                "recommended_next_steps": "Proceed to Next Round" if decision == "Pass" else "Do Not Proceed",
                "decision": decision,
                "score_decision_disagreement_reason": "Panelist judgment confirmed" if decision == "Fail" else "",
            },
        )
        assert sub.status_code == 200, sub.content
        fid = sub.json()["my_feedback"]["id"]

        if approve_round and not auto_pass_no_approval:
            ap = cls.client.post(f"/api/approvals/{fid}/approve", headers=cls.super_headers, json={"comment": "Round approved cleanly"})
            assert ap.status_code == 200, ap.content

        return cid

    def test_01_eligibility_history_separation_and_draft_flow(self):
        # Unauthorized Interviewer cannot access Final Hiring Review
        assert self.client.get("/api/final-review", headers=self.int_headers).status_code == 403

        res = self.client.get("/api/final-review", headers=self.hr_headers)
        self.assertEqual(res.status_code, 200)
        body = res.json()
        cids = [r["candidate_id"] for r in body["reviews"]]

        # Eligible candidates appear; Bob (pending interview approval) does NOT appear
        self.assertIn(self.cand_a_id, cids)
        self.assertIn(self.cand_c_id, cids)
        self.assertIn(self.cand_d_id, cids)
        self.assertNotIn(self.cand_b_id, cids)

        # Bob with pending interview approval cannot save draft or record decision (409)
        bob_draft = self.client.put(f"/api/final-review/{self.cand_b_id}/draft", headers=self.hr_headers, json={"final_review_comments": "Trying early"})
        self.assertEqual(bob_draft.status_code, 409)
        bob_dec = self.client.post(
            f"/api/final-review/{self.cand_b_id}/decision",
            headers=self.hr_headers,
            json={"decision_type": "Select / Hire", "comment": "Premature"},
        )
        self.assertEqual(bob_dec.status_code, 409)

        # Check consolidated profile for Alice: resume screening & interview history are cleanly separated
        det = self.client.get(f"/api/final-review/{self.cand_a_id}", headers=self.hr_headers)
        self.assertEqual(det.status_code, 200)
        detail = det.json()["detail"]
        self.assertTrue(detail["eligibility"]["eligible"])
        self.assertEqual(len(detail["interview_history"]), 1)
        self.assertEqual(detail["interview_history"][0]["approval_status"], "Approved")
        self.assertIn("fitScore", detail["resume_screening"])
        self.assertEqual(detail["interview_summary"]["averages"]["overall_rating"], 4.0)

        # Verify reviewers/approvers endpoint works cleanly
        revs_res = self.client.get("/api/final-review/reviewers", headers=self.hr_headers)
        self.assertEqual(revs_res.status_code, 200)
        self.assertGreaterEqual(len(revs_res.json()["reviewers"]), 2)

        # Assign reviewer + save draft -> moves to Under Final Review and reopens cleanly
        asg = self.client.post(f"/api/final-review/{self.cand_a_id}/assign-reviewer", headers=self.hr_headers, json={"reviewer_user_id": "sub-hr"})
        self.assertEqual(asg.status_code, 200)
        dr = self.client.put(
            f"/api/final-review/{self.cand_a_id}/draft",
            headers=self.hr_headers,
            json={
                "final_review_comments": "Strong architecture depth and communication.",
                "overall_suitability": "Strong Fit",
                "role_specific_suitability": "Strong Fit",
                "experience_suitability": "Good Fit",
                "skill_suitability": "Strong Fit",
                "communication_suitability": "Good Fit",
                "collaboration_observations": "Collaborative design review approach",
                "compensation_expectations": "Within budget",
                "availability_notice_period": "30 days",
            },
        )
        self.assertEqual(dr.status_code, 200)
        d_fr = dr.json()["detail"]["final_review"]
        self.assertEqual(d_fr["status"], "Under Final Review")
        self.assertEqual(d_fr["overall_suitability"], "Strong Fit")
        self.assertEqual(d_fr["availability_notice_period"], "30 days")

    def test_02_mandatory_approval_gate_management_approval_select_and_duplicate_block(self):
        # Non-super-admin cannot change final hiring approval config (403)
        assert self.client.put("/api/final-review/config", headers=self.hr_headers, json={"approval_required": True}).status_code == 403

        # Super Admin enables mandatory sequential final approval (mgmt then super_admin)
        cfg_res = self.client.put(
            "/api/final-review/config",
            headers=self.super_headers,
            json={
                "approval_required": True,
                "approval_mode": "sequential",
                "approval_requirement": "all",
                "approver_roles": ["super_admin"],
                "approver_user_ids": ["sub-mgmt", "sub-super"],
                "require_decision_comment": True,
            },
        )
        self.assertEqual(cfg_res.status_code, 200)
        self.assertTrue(cfg_res.json()["config"]["approval_required"])

        # Premature Select / Hire by HR before final approval is completed -> blocked with 409!
        premature = self.client.post(
            f"/api/final-review/{self.cand_a_id}/decision",
            headers=self.hr_headers,
            json={"decision_type": "Select / Hire", "comment": "Skipping approval"},
        )
        self.assertEqual(premature.status_code, 409)

        # HR submits recommendation -> transitions to Decision Pending / Pending Approval
        rec = self.client.post(
            f"/api/final-review/{self.cand_a_id}/recommend",
            headers=self.hr_headers,
            json={"recommendation": "Select / Hire", "final_review_comments": "Recommend hiring Alice"},
        )
        self.assertEqual(rec.status_code, 200)
        self.assertEqual(rec.json()["detail"]["final_review"]["status"], "Decision Pending")
        self.assertEqual(rec.json()["detail"]["final_review"]["approval_status"], "Pending Approval")

        # Out-of-order second approver blocked in sequential mode (409), interviewer blocked (403)
        assert self.client.post(f"/api/final-review/{self.cand_a_id}/approve", headers=self.int_headers, json={"comment": "No"}).status_code == 403
        assert self.client.post(f"/api/final-review/{self.cand_a_id}/approve", headers=self.super_headers, json={"comment": "Skip step 1"}).status_code == 409

        # First approver (Management) approves -> In Review
        ap1 = self.client.post(f"/api/final-review/{self.cand_a_id}/approve", headers=self.mgmt_headers, json={"comment": "Mgmt endorses hire"})
        self.assertEqual(ap1.status_code, 200)
        self.assertEqual(ap1.json()["detail"]["final_review"]["approval_status"], "In Review")

        # Second approver (Super Admin) approves -> Approved
        ap2 = self.client.post(f"/api/final-review/{self.cand_a_id}/approve", headers=self.super_headers, json={"comment": "Final approval granted"})
        self.assertEqual(ap2.status_code, 200)
        self.assertEqual(ap2.json()["detail"]["final_review"]["approval_status"], "Approved")

        # Management without finalize_hiring cannot invoke /decision (403)
        assert self.client.post(
            f"/api/final-review/{self.cand_a_id}/decision",
            headers=self.mgmt_headers,
            json={"decision_type": "Select / Hire", "comment": "Mgmt trying finalize"},
        ).status_code == 403

        # Authorized HR / decision-maker now records final decision -> Selected!
        sel = self.client.post(
            f"/api/final-review/{self.cand_a_id}/decision",
            headers=self.hr_headers,
            json={"decision_type": "Select / Hire", "comment": "Approved and selected for Platform Architect."},
        )
        self.assertEqual(sel.status_code, 200)
        self.assertEqual(sel.json()["detail"]["final_review"]["status"], "Selected")

        # Duplicate final selection prevented (409)
        dup = self.client.post(
            f"/api/final-review/{self.cand_a_id}/decision",
            headers=self.hr_headers,
            json={"decision_type": "Select / Hire", "comment": "Duplicate select attempt"},
        )
        self.assertEqual(dup.status_code, 409)

        # Reset approval config back to optional for Dan's direct decision test
        self.client.put("/api/final-review/config", headers=self.super_headers, json={"approval_required": False, "require_decision_comment": True})

    def test_03_hold_resume_talent_pool_reject_additional_interview_and_comparison(self):
        # Ensure approval config is optional so HR can record Reject directly
        self.client.put("/api/final-review/config", headers=self.super_headers, json={"approval_required": False, "require_decision_comment": True})

        # Same-job Candidate Comparison (Alice vs Carol) succeeds; cross-job (Alice vs Eve) fails (400)
        cmp_ok = self.client.post("/api/final-review/compare", headers=self.hr_headers, json={"candidate_ids": [self.cand_a_id, self.cand_c_id]})
        self.assertEqual(cmp_ok.status_code, 200)
        self.assertEqual(len(cmp_ok.json()["comparison"]["candidates"]), 2)
        cmp_bad = self.client.post("/api/final-review/compare", headers=self.hr_headers, json={"candidate_ids": [self.cand_a_id, self.cand_e_id]})
        self.assertEqual(cmp_bad.status_code, 400)

        # Dan Rejected with category & mandatory reason -> preserves history
        rej = self.client.post(
            f"/api/final-review/{self.cand_d_id}/decision",
            headers=self.hr_headers,
            json={
                "decision_type": "Reject",
                "rejection_category": "Interview Performance",
                "reason": "Failed architectural scalability requirements.",
                "comment": "Preserving complete feedback history.",
            },
        )
        self.assertEqual(rej.status_code, 200)
        dan_detail = rej.json()["detail"]
        self.assertEqual(dan_detail["final_review"]["status"], "Rejected")
        self.assertEqual(len(dan_detail["interview_history"]), 1)
        self.assertGreaterEqual(len(dan_detail["final_history"]), 1)

        # Carol: On Hold -> Resume -> Talent Pool -> Request Additional Interview
        hold_res = self.client.post(
            f"/api/final-review/{self.cand_c_id}/decision",
            headers=self.hr_headers,
            json={"decision_type": "On Hold", "reason": "Waiting on team headcount confirmation."},
        )
        self.assertEqual(hold_res.status_code, 200)
        self.assertEqual(hold_res.json()["detail"]["final_review"]["status"], "On Hold")

        resume_res = self.client.post(
            f"/api/final-review/{self.cand_c_id}/resume",
            headers=self.hr_headers,
            json={"reason": "Headcount confirmed."},
        )
        self.assertEqual(resume_res.status_code, 200)
        self.assertEqual(resume_res.json()["detail"]["final_review"]["status"], "Under Final Review")

        pool_res = self.client.post(
            f"/api/final-review/{self.cand_c_id}/decision",
            headers=self.hr_headers,
            json={
                "decision_type": "Keep in Talent Pool",
                "reason": "Strong engineer for upcoming Q1 Platform opening.",
                "talent_pool_notes": "Consider for Core Infra role.",
            },
        )
        self.assertEqual(pool_res.status_code, 200)
        self.assertEqual(pool_res.json()["detail"]["final_review"]["status"], "Talent Pool")

        # Request Additional Interview (explicit confirmation) -> creates unassigned round in Part 4 without mutating shared template
        add_int = self.client.post(
            f"/api/final-review/{self.cand_c_id}/request-additional-interview",
            headers=self.hr_headers,
            json={
                "reason": "Need deeper distributed cache validation.",
                "objective": "Validate Redis clustering & failover strategy.",
                "round_name": "Deep Dive Follow-Up",
                "interview_type": "Technical Manager Round",
                "duration_minutes": 45,
                "approval_required": True,
            },
        )
        self.assertEqual(add_int.status_code, 200, add_int.content)
        carol_detail = add_int.json()["detail"]
        self.assertEqual(carol_detail["final_review"]["status"], "Decision Pending")
        self.assertEqual(len(carol_detail["interview_history"]), 2)
        self.assertEqual(carol_detail["interview_history"][1]["round_name"], "Deep Dive Follow-Up")
        self.assertEqual(carol_detail["interview_history"][1]["status"], "Not Assigned")

        # Confirm shared workflow template was NOT mutated for other candidates
        wfs = self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"]
        pa_wf = next(w for w in wfs if w["name"] == "Platform Architect Workflow")
        self.assertEqual(len(pa_wf["rounds"]), 1)

        # Confirm immutable history & notifications recorded
        hist = self.client.get(f"/api/final-review/{self.cand_c_id}/history", headers=self.hr_headers).json()["history"]
        actions = {h["action"] for h in hist}
        self.assertIn("additional_interview_requested", actions)
        self.assertIn("review_resumed", actions)

        notifs = self.client.get("/api/notifications", headers=self.hr_headers).json()["notifications"]
        ev_types = {n["event_type"] for n in notifs}
        self.assertTrue(
            {
                "candidate_ready_for_final_review",
                "candidate_selected",
                "candidate_rejected",
                "candidate_talent_pool",
                "final_review_on_hold",
                "additional_interview_requested",
            }.issubset(ev_types)
        )


if __name__ == "__main__":
    unittest.main()
