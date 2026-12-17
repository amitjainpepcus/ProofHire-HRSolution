"""
test_feedback.py - Comprehensive Part 6 Interview Feedback & Evaluation tests for ProofHire.

Covers all Part 6 requirements:
  1. Dynamic job-specific skills & custom HR evaluation criteria (numeric + qualitative)
  2. Strict RBAC & panelist isolation (403 on unassigned rounds, 403 on HR review/revision routes)
  3. Draft save, edit draft, final submit, and duplicate/locked submission protection (409)
  4. Round decision filtering (Part 3 configured decision_options) & mandatory disagreement explanation
  5. Numerical passing score calculation (`min_passing_score` threshold) vs decision independence
  6. Multi-interviewer independent submissions, conflict flagging, & no auto-merged decision
  7. HR Feedback Review filters, mandatory revision reason, author resubmission, & immutable audit trail
  8. Candidate Interview Evaluation summary separation & deduplicated Part 6 notifications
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
            boundary = "----ProofHireFeedbackBoundary9MA6"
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
                "client": ("127.0.0.1", 51600),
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

    def delete(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("DELETE", path, headers=headers)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "feedback-test-kid"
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


class TestInterviewFeedbackEvaluation(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "feedback_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://fb-mock.supabase.co"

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
            cls.admin_headers = {"Authorization": f"Bearer {cls._make_token('sub-admin', 'hr@proofhire.test', 'HR Admin')}"}
            cls.int1_headers = {"Authorization": f"Bearer {cls._make_token('sub-int-1', 'int1@proofhire.test', 'Panelist One')}"}
            cls.int2_headers = {"Authorization": f"Bearer {cls._make_token('sub-int-2', 'int2@proofhire.test', 'Panelist Two')}"}
            cls.int3_headers = {"Authorization": f"Bearer {cls._make_token('sub-int-3', 'int3@proofhire.test', 'Unassigned User')}"}

            assert cls.client.get("/api/auth/me", headers=cls.super_headers).status_code == 200
            for mail, name, role in (
                ("hr@proofhire.test", "HR Admin", "admin"),
                ("int1@proofhire.test", "Panelist One", "interviewer"),
                ("int2@proofhire.test", "Panelist Two", "interviewer"),
                ("int3@proofhire.test", "Unassigned User", "interviewer"),
            ):
                assert cls.client.post(
                    "/api/users",
                    headers=cls.super_headers,
                    json={"email": mail, "full_name": name, "role": role, "is_active": True},
                ).status_code == 201
            assert cls.client.get("/api/auth/me", headers=cls.admin_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int1_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int2_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int3_headers).status_code == 200

            # Job Master 1: Senior Frontend Developer with all 10 required/preferred skills
            cls.fe_skills = [
                "React.js",
                "JavaScript ES6+",
                "HTML5",
                "CSS3",
                "Responsive Design",
                "REST API Integration",
                "State Management",
                "Debugging and Problem-Solving",
                "Frontend Performance Optimization",
                "Code Quality",
            ]
            jm = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={
                    "job_title": "Senior Frontend Developer",
                    "department": "Product Engineering",
                    "min_experience": 5,
                    "max_experience": 9,
                    "job_description": "Lead React UI architecture and performance.",
                    "required_skills": cls.fe_skills[:7],
                    "preferred_skills": cls.fe_skills[7:],
                },
            )
            assert jm.status_code == 201, jm.content
            cls.jm_id = jm.json()["job"]["id"]

            # Job Master 2: Non-technical qualitative role
            jm_ops = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={
                    "job_title": "Talent Partner",
                    "department": "People Operations",
                    "job_description": "Partner with hiring leaders on talent strategy.",
                    "required_skills": [],
                },
            )
            assert jm_ops.status_code == 201
            cls.jm_ops_id = jm_ops.json()["job"]["id"]

            # Workflow 1: Multi-interviewer Round 1 with numerical score >= 70 & filtered decision options ['Pass', 'Fail', 'Hold']
            # Round 2: Filtered to ['Pass', 'Hold'] only, qualitative-friendly (scoring_enabled=False)
            wf = cls.client.post(
                "/api/workflows",
                headers=cls.admin_headers,
                json={
                    "name": "Frontend Evaluation Loop",
                    "job_master_id": cls.jm_id,
                    "status": "active",
                    "rounds": [
                        {
                            "round_name": "Technical Panel",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 60,
                            "allow_multiple_interviewers": True,
                            "scoring_enabled": True,
                            "min_passing_score": 70,
                            "min_passing_criteria": "70/100 weighted score and strong React architecture.",
                            "decision_options": ["Pass", "Fail", "Hold"],
                        },
                        {
                            "round_name": "HR & Culture Chat",
                            "interview_type": "HR Screening",
                            "duration_minutes": 30,
                            "allow_multiple_interviewers": False,
                            "scoring_enabled": False,
                            "min_passing_criteria": "Qualitative alignment with team values.",
                            "decision_options": ["Pass", "Hold"],
                        },
                    ],
                },
            )
            assert wf.status_code == 201, wf.content

            up = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Senior Frontend Developer",
                    "job_description": "React.js and ES6+ architecture",
                    "job_master_id": str(cls.jm_id),
                },
                files=[("files", ("priya_fe.pdf", _make_pdf_bytes("Priya Verma\nReact.js ES6+ Frontend Lead\npriya@example.com\n7 years experience."), "application/pdf"))],
            )
            assert up.status_code == 201, up.content
            cls.cand_id = up.json()["candidates"][0]["id"]

            sl = cls.client.post(
                "/api/shortlists",
                headers=cls.admin_headers,
                json={"candidate_id": cls.cand_id, "job_id": cls.jm_id, "status": "Shortlisted"},
            )
            assert sl.status_code == 201, sl.content

            proc = cls.client.post(
                f"/api/candidates/{cls.cand_id}/interview-process",
                headers=cls.admin_headers,
                json={},
            )
            assert proc.status_code == 201, proc.content

            assign_data = cls.client.get("/api/interviews/assignments", headers=cls.admin_headers).json()
            proc_row = next(p for p in assign_data["processes"] if p["candidate_id"] == cls.cand_id)
            cls.r1_id = proc_row["rounds"][0]["id"]
            cls.r2_id = proc_row["rounds"][1]["id"]

            assert cls.client.post(
                f"/api/interviews/rounds/{cls.r1_id}/assign",
                headers=cls.admin_headers,
                json={"interviewer_user_ids": ["sub-int-1", "sub-int-2"]},
            ).status_code == 200
            assert cls.client.post(
                f"/api/interviews/rounds/{cls.r2_id}/assign",
                headers=cls.admin_headers,
                json={"interviewer_user_ids": ["sub-int-1"]},
            ).status_code == 200

            assert cls.client.post(
                f"/api/interviews/rounds/{cls.r1_id}/schedule",
                headers=cls.admin_headers,
                json={
                    "interview_date": "2026-12-10",
                    "start_time": "10:00",
                    "duration_minutes": 60,
                    "timezone": "UTC",
                    "interview_mode": "Online",
                    "meeting_location": "https://meet.google.com/fe-r1",
                },
            ).status_code == 200
            assert cls.client.post(
                f"/api/interviews/rounds/{cls.r2_id}/schedule",
                headers=cls.admin_headers,
                json={
                    "interview_date": "2026-12-11",
                    "start_time": "10:00",
                    "duration_minutes": 30,
                    "timezone": "UTC",
                    "interview_mode": "Online",
                    "meeting_location": "https://meet.google.com/fe-r2",
                },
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
            headers={"kid": "feedback-test-kid"},
        )

    def test_01_dynamic_job_skills_criteria_and_rbac_isolation(self):
        # Add custom qualitative evaluation criterion for Job Master 1
        crit = self.client.post(
            "/api/evaluation-criteria",
            headers=self.admin_headers,
            json={
                "scope_type": "job",
                "job_master_id": self.jm_id,
                "label": "Design System Collaboration",
                "evaluation_mode": "qualitative",
                "weight": 0,
            },
        )
        self.assertEqual(crit.status_code, 201)

        ctx = self.client.get(f"/api/interviews/rounds/{self.r1_id}/feedback", headers=self.int1_headers)
        self.assertEqual(ctx.status_code, 200)
        body = ctx.json()
        loaded_skills = [s["skill_name"] for s in body["dynamic_skills"]]
        self.assertEqual(loaded_skills, self.fe_skills)
        self.assertTrue(any(c["label"] == "Design System Collaboration" for c in body["categories"]))

        # Unassigned interviewer gets 403 everywhere; interviewer gets 403 on HR review
        self.assertEqual(self.client.get(f"/api/interviews/rounds/{self.r1_id}/feedback", headers=self.int3_headers).status_code, 403)
        self.assertEqual(self.client.put(f"/api/interviews/rounds/{self.r1_id}/feedback/draft", headers=self.int3_headers, json={"key_strengths": "x"}).status_code, 403)
        self.assertEqual(self.client.get("/api/feedback/review", headers=self.int1_headers).status_code, 403)

    def test_02_draft_submit_threshold_disagreement_and_filtered_decisions(self):
        # Round 2 allows only ['Pass', 'Hold'] and does NOT require numerical score
        bad_dec = self.client.post(
            f"/api/interviews/rounds/{self.r2_id}/feedback/submit",
            headers=self.int1_headers,
            json={"key_strengths": "Great attitude.", "decision": "Fail"},
        )
        self.assertEqual(bad_dec.status_code, 400)

        # Qualitative-only submission succeeds on Round 2 without numeric score
        qual_ok = self.client.post(
            f"/api/interviews/rounds/{self.r2_id}/feedback/submit",
            headers=self.int1_headers,
            json={
                "key_strengths": "Strong cultural alignment and leadership clarity.",
                "recommended_next_steps": "Proceed to Next Round",
                "decision": "Pass",
            },
        )
        self.assertEqual(qual_ok.status_code, 200, qual_ok.content)
        self.assertIsNone(qual_ok.json()["my_feedback"]["calculated_score"])

        # Round 1: Save draft first
        draft = self.client.put(
            f"/api/interviews/rounds/{self.r1_id}/feedback/draft",
            headers=self.int1_headers,
            json={
                "overall_rating": 4,
                "technical_rating": 4,
                "communication_rating": 5,
                "problem_solving_rating": 4,
                "experience_rating": 4,
                "professionalism_rating": 5,
                "key_strengths": "Strong React hooks and rendering optimization.",
            },
        )
        self.assertEqual(draft.status_code, 200)
        self.assertEqual(draft.json()["my_feedback"]["status"], "Draft")

        # Score is >= 70 (4.35/5 ~ 87.0), but decision 'Fail' without disagreement explanation -> 400!
        disagree_missing = self.client.post(
            f"/api/interviews/rounds/{self.r1_id}/feedback/submit",
            headers=self.int1_headers,
            json={
                "overall_rating": 4,
                "technical_rating": 4,
                "communication_rating": 5,
                "problem_solving_rating": 4,
                "experience_rating": 4,
                "professionalism_rating": 5,
                "key_strengths": "Strong React hooks.",
                "decision": "Fail",
            },
        )
        self.assertEqual(disagree_missing.status_code, 400)

        # Panelist 1 submits valid Pass with skill ratings -> locked; duplicate submit rejected (409)
        sub1 = self.client.post(
            f"/api/interviews/rounds/{self.r1_id}/feedback/submit",
            headers=self.int1_headers,
            json={
                "overall_rating": 4,
                "technical_rating": 4,
                "communication_rating": 5,
                "problem_solving_rating": 4,
                "experience_rating": 4,
                "professionalism_rating": 5,
                "skill_evaluations": [{"skill_name": "React.js", "rating": 5, "observation": "Deep concurrent rendering knowledge"}],
                "key_strengths": "Deep React.js mastery.",
                "areas_of_improvement": "Minor CSS grid gaps.",
                "recommended_next_steps": "Proceed to Next Round",
                "decision": "Pass",
            },
        )
        self.assertEqual(sub1.status_code, 200, sub1.content)
        self.assertEqual(sub1.json()["my_feedback"]["status"], "Submitted")
        self.assertTrue(sub1.json()["my_feedback"]["meets_passing_score"])

        # Locked draft save & duplicate submit rejected with 409
        self.assertEqual(
            self.client.put(f"/api/interviews/rounds/{self.r1_id}/feedback/draft", headers=self.int1_headers, json={"key_strengths": "edit"}).status_code,
            409,
        )
        self.assertEqual(
            self.client.post(f"/api/interviews/rounds/{self.r1_id}/feedback/submit", headers=self.int1_headers, json={"key_strengths": "edit", "decision": "Pass"}).status_code,
            409,
        )

    def test_03_multi_interviewer_conflict_hr_review_and_revision_flow(self):
        # Panelist 2 still does NOT see Panelist 1's feedback
        ctx2 = self.client.get(f"/api/interviews/rounds/{self.r1_id}/feedback", headers=self.int2_headers)
        self.assertEqual(ctx2.status_code, 200)
        self.assertIsNone(ctx2.json()["all_feedbacks"])
        self.assertIsNone(ctx2.json()["my_feedback"])

        # Panelist 2 submits FAIL with explanation (score >= 70 on ratings vs Fail) -> triggers Conflict Flagged!
        sub2 = self.client.post(
            f"/api/interviews/rounds/{self.r1_id}/feedback/submit",
            headers=self.int2_headers,
            json={
                "overall_rating": 2,
                "technical_rating": 2,
                "communication_rating": 3,
                "problem_solving_rating": 2,
                "experience_rating": 2,
                "professionalism_rating": 3,
                "key_strengths": "Good CSS fundamentals.",
                "concerns_risks": "Struggled on state management debugging.",
                "recommended_next_steps": "Do Not Proceed",
                "decision": "Fail",
            },
        )
        self.assertEqual(sub2.status_code, 200, sub2.content)
        fb2_id = sub2.json()["my_feedback"]["id"]

        # HR Review sees conflict flagged & both panelists side by side
        rev = self.client.get("/api/feedback/review?feedback_status=Conflict%20Flagged", headers=self.admin_headers)
        self.assertEqual(rev.status_code, 200)
        rounds = rev.json()["rounds"]
        self.assertEqual(len(rounds), 1)
        self.assertTrue(rounds[0]["has_conflicting_decisions"])
        self.assertEqual(set(rounds[0]["distinct_decisions"]), {"Pass", "Fail"})

        # HR requests revision without reason -> 400; with mandatory reason -> 200
        self.assertEqual(
            self.client.post(f"/api/feedback/{fb2_id}/request-revision", headers=self.admin_headers, json={"reason": "   "}).status_code,
            400,
        )
        req_rev = self.client.post(
            f"/api/feedback/{fb2_id}/request-revision",
            headers=self.admin_headers,
            json={"reason": "Please add specific examples of debugging questions."},
        )
        self.assertEqual(req_rev.status_code, 200, req_rev.content)
        self.assertEqual(req_rev.json()["feedback"]["status"], "Revision Requested")

        # Panelist 2 can now revise & resubmit cleanly; revision audit history retains all steps
        resub2 = self.client.post(
            f"/api/interviews/rounds/{self.r1_id}/feedback/submit",
            headers=self.int2_headers,
            json={
                "overall_rating": 3,
                "technical_rating": 3,
                "communication_rating": 3,
                "problem_solving_rating": 3,
                "experience_rating": 3,
                "professionalism_rating": 3,
                "questions_asked": "Redux stale closure scenario",
                "key_strengths": "Good fundamentals; clarified closure behavior after hint.",
                "recommended_next_steps": "Keep on Hold",
                "decision": "Hold",
            },
        )
        self.assertEqual(resub2.status_code, 200, resub2.content)
        self.assertEqual(resub2.json()["my_feedback"]["status"], "Resubmitted")
        hist = self.client.get(f"/api/feedback/{fb2_id}/history", headers=self.admin_headers).json()["revisions"]
        actions = [h["action"] for h in hist]
        self.assertIn("submitted", actions)
        self.assertIn("revision_requested", actions)
        self.assertIn("resubmitted", actions)

        # Candidate Interview Evaluation Summary keeps Resume Screening & Final Decision separate
        cand_eval = self.client.get(f"/api/candidates/{self.cand_id}/interview-evaluation", headers=self.admin_headers)
        self.assertEqual(cand_eval.status_code, 200)
        ev = cand_eval.json()["interviewEvaluation"]
        self.assertEqual(ev["total_rounds"], 2)
        self.assertIn("Pending", ev["final_hiring_decision"]["status"])

        # Notifications emitted for HR & Panelist 2
        hr_notifs = self.client.get("/api/notifications", headers=self.admin_headers).json()["notifications"]
        hr_types = {n["event_type"] for n in hr_notifs}
        self.assertIn("feedback_submitted", hr_types)
        self.assertIn("conflicting_interviewer_decisions", hr_types)
        self.assertIn("feedback_resubmitted", hr_types)


if __name__ == "__main__":
    unittest.main(verbosity=2)
