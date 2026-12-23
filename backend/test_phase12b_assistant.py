"""
test_phase12b_assistant.py - Phase 12B Central Hiring Workflow Assistant (Chat + Voice Foundation) tests.

Covers:
  1. Text & voice-mode conversation persistence with safe non-PII context references
  2. Context-aware /api/assistant/context endpoint (job, candidate, round, role/permissions, suggested prompts)
  3. Gemini structured response integration with context & recent history + graceful fallback
  4. Existing candidate evaluation (`ai_agent.evaluate_candidate`) still works untouched
  5. Role Master custom role & interviewer permission enforcement (no unauthorized candidate/job/round leaks)
  6. Human safety guardrails: drafts never auto-save/submit; autonomous execution blocked
  7. User-scoped conversation history & Clear conversation (`DELETE /api/assistant/conversations/{id}`)
  8. Audit log recording for assistant queries, clears, and blocked unauthorized attempts
"""

import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import jwt
import pymupdf as fitz
from cryptography.hazmat.primitives.asymmetric import rsa

import ai_agent as ai_module
import auth as auth_module
import database as db_module
import hiring_agents as ha_module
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
            boundary = "----ProofHire12BBoundary"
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
            "client": ("127.0.0.1", 52200),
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
            return _Response(sent_status, sent_headers, b"".join(chunks))

        return asyncio.run(_run())

    def get(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("GET", path, headers=headers)

    def post(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None, data: Any = None, files: Any = None) -> _Response:
        return self.request("POST", path, headers=headers, json_body=json, data=data, files=files)

    def put(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PUT", path, headers=headers, json_body=json)

    def patch(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PATCH", path, headers=headers, json_body=json)

    def delete(self, path: str, headers: Optional[Dict[str, str]] = None) -> _Response:
        return self.request("DELETE", path, headers=headers)


def _make_pdf_bytes(text: str) -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_numbers = private_key.public_key().public_numbers()

    def _b64uint(val: int) -> str:
        raw = val.to_bytes((val.bit_length() + 7) // 8, "big")
        return jwt.utils.base64url_encode(raw).decode("ascii")

    jwk = {
        "kty": "RSA",
        "kid": "test-12b-kid-1",
        "use": "sig",
        "alg": "RS256",
        "n": _b64uint(public_numbers.n),
        "e": _b64uint(public_numbers.e),
    }
    return private_key, {"keys": [jwk]}


class TestPhase12BCentralAssistant(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmpdir = tempfile.TemporaryDirectory()
        cls.prev_db_path = db_module.DB_PATH
        cls.prev_upload_dir = main_module.UPLOAD_DIR
        cls.prev_env = {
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

        cls.db_path = os.path.join(cls.tmpdir.name, "phase12b_test.db")
        cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
        os.makedirs(cls.upload_dir, exist_ok=True)
        db_module.DB_PATH = cls.db_path
        main_module.UPLOAD_DIR = cls.upload_dir

        cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
        cls.supabase_url = "https://phase12b-mock.supabase.co"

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

        cls.super_headers = {"Authorization": f"Bearer {cls._make_token('sub-super-12b', 'super@proofhire.test', 'Super Admin')}"}
        cls.hr_headers = {"Authorization": f"Bearer {cls._make_token('sub-hr-12b', 'hr@proofhire.test', 'HR Admin')}"}
        cls.int1_headers = {"Authorization": f"Bearer {cls._make_token('sub-int1-12b', 'int1@proofhire.test', 'Interviewer One')}"}
        cls.int2_headers = {"Authorization": f"Bearer {cls._make_token('sub-int2-12b', 'int2@proofhire.test', 'Interviewer Two')}"}

        # Bootstrap super admin and create HR + Interviewers + custom Job-only role user
        assert cls.client.get("/api/auth/me", headers=cls.super_headers).status_code == 200
        assert cls.client.post("/api/users", headers=cls.super_headers, json={"full_name": "HR Admin", "email": "hr@proofhire.test", "role": "admin", "supabase_user_id": "sub-hr-12b"}).status_code == 201
        assert cls.client.post("/api/users", headers=cls.super_headers, json={"full_name": "Interviewer One", "email": "int1@proofhire.test", "role": "interviewer", "supabase_user_id": "sub-int1-12b"}).status_code == 201
        assert cls.client.post("/api/users", headers=cls.super_headers, json={"full_name": "Interviewer Two", "email": "int2@proofhire.test", "role": "interviewer", "supabase_user_id": "sub-int2-12b"}).status_code == 201

        rm = cls.client.post(
            "/api/role-master",
            headers=cls.super_headers,
            json={
                "role_name": "Job Designer",
                "description": "Can manage Job Masters only, no candidate access.",
                "permissions": ["manage_jobs"],
            },
        )
        assert rm.status_code == 201
        cls.job_only_headers = {"Authorization": f"Bearer {cls._make_token('sub-jobonly-12b', 'jobonly@proofhire.test', 'Job Only')}"}
        assert cls.client.post("/api/users", headers=cls.super_headers, json={"full_name": "Job Only", "email": "jobonly@proofhire.test", "role": "job_designer", "supabase_user_id": "sub-jobonly-12b"}).status_code == 201

        # Create Job Master, Workflow, two candidates (one assigned to int1, one unassigned)
        jm = cls.client.post(
            "/api/jobs",
            headers=cls.hr_headers,
            json={
                "job_title": "Principal Backend Engineer",
                "department": "Platform",
                "job_overview": "Lead high-scale Python and FastAPI core services.",
                "job_description": "Design distributed backend systems, mentor engineers, and own reliability.",
                "required_skills": ["Python", "FastAPI", "PostgreSQL"],
                "preferred_skills": ["Kubernetes"],
            },
        )
        assert jm.status_code == 201
        cls.jm_id = jm.json()["job"]["id"]

        wf = cls.client.post(
            "/api/workflows",
            headers=cls.hr_headers,
            json={
                "name": "Backend Loop",
                "job_master_id": cls.jm_id,
                "status": "active",
                "rounds": [
                    {
                        "sequence_order": 1,
                        "round_name": "Architecture Screen",
                        "interview_type": "Technical Interview",
                        "duration_minutes": 45,
                        "approval_required": True,
                    }
                ],
            },
        )
        assert wf.status_code == 201

        up1 = cls.client.post(
            "/api/resumes/upload",
            headers=cls.hr_headers,
            data={"job_master_id": str(cls.jm_id), "job_title": "Principal Backend Engineer"},
            files=[("files", ("alice_backend.pdf", _make_pdf_bytes("Alice Backend\nalice@example.com\n8 years Python FastAPI PostgreSQL"), "application/pdf"))],
        )
        assert up1.status_code == 201
        cls.cand1_id = up1.json()["candidates"][0]["id"]
        jid1 = up1.json()["candidates"][0].get("job_id") or cls.jm_id
        assert cls.client.post("/api/shortlists", headers=cls.hr_headers, json={"candidate_id": cls.cand1_id, "job_id": jid1}).status_code == 201
        assert cls.client.post(f"/api/candidates/{cls.cand1_id}/interview-process", headers=cls.hr_headers, json={}).status_code == 201

        up2 = cls.client.post(
            "/api/resumes/upload",
            headers=cls.hr_headers,
            data={"job_master_id": str(cls.jm_id), "job_title": "Principal Backend Engineer"},
            files=[("files", ("secret_bob.pdf", _make_pdf_bytes("Secret Bob\nbob@example.com\n5 years Python"), "application/pdf"))],
        )
        assert up2.status_code == 201
        cls.cand2_id = up2.json()["candidates"][0]["id"]

        procs = cls.client.get("/api/interviews/assignments", headers=cls.hr_headers).json()["processes"]
        cls.round1_id = next(p for p in procs if p["candidate_id"] == cls.cand1_id)["rounds"][0]["id"]
        assert cls.client.post(
            f"/api/interviews/rounds/{cls.round1_id}/assign",
            headers=cls.hr_headers,
            json={"interviewer_user_ids": ["sub-int1-12b"]},
        ).status_code == 200

    @classmethod
    def tearDownClass(cls):
        cls.jwks_patcher.stop()
        db_module.DB_PATH = cls.prev_db_path
        main_module.UPLOAD_DIR = cls.prev_upload_dir
        for k, v in cls.prev_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        auth_module._jwks_clients.clear()
        try:
            cls.tmpdir.cleanup()
        except OSError:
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
                "iat": now - 10,
                "exp": now + 3600,
                "user_metadata": {"full_name": name},
            },
            cls.private_key,
            algorithm="RS256",
            headers={"kid": "test-12b-kid-1"},
        )

    def test_01_context_endpoint_and_permission_scoping(self):
        # HR gets full candidate + job + round context and page-specific prompts
        res = self.client.get(
            f"/api/assistant/context?screen=profile&candidate_id={self.cand1_id}&interview_round_id={self.round1_id}",
            headers=self.hr_headers,
        )
        self.assertEqual(res.status_code, 200)
        ctx = res.json()["context"]
        self.assertEqual(ctx["candidate"]["name"], "Alice Backend")
        self.assertEqual(ctx["selected_job"]["job_title"], "Principal Backend Engineer")
        self.assertEqual(ctx["interview_round"]["round_name"], "Architecture Screen")
        self.assertGreaterEqual(len(ctx["suggested_prompts"]), 2)

        # Interviewer 1 CAN get context for assigned cand1, CANNOT get context for unassigned cand2
        ok_iv = self.client.get(
            f"/api/assistant/context?screen=my-interviews&candidate_id={self.cand1_id}",
            headers=self.int1_headers,
        )
        self.assertEqual(ok_iv.status_code, 200)
        deny_iv = self.client.get(
            f"/api/assistant/context?screen=my-interviews&candidate_id={self.cand2_id}",
            headers=self.int1_headers,
        )
        self.assertEqual(deny_iv.status_code, 403)

        # Custom Role Master 'job_designer' can access job context, blocked from candidate context (403)
        job_ok = self.client.get(
            f"/api/assistant/context?screen=jobs&job_master_id={self.jm_id}",
            headers=self.job_only_headers,
        )
        self.assertEqual(job_ok.status_code, 200)
        self.assertEqual(job_ok.json()["context"]["selected_job"]["job_title"], "Principal Backend Engineer")

        cand_deny = self.client.get(
            f"/api/assistant/context?screen=candidates&candidate_id={self.cand1_id}",
            headers=self.job_only_headers,
        )
        self.assertEqual(cand_deny.status_code, 403)

    def test_02_gemini_context_response_and_graceful_fallback(self):
        # Verify Gemini integration receives verified context + conversation history
        captured_prompts: List[str] = []

        def _fake_structured(provider, model, prompt, schema_model, tool_name, system_prompt=""):
            captured_prompts.append(prompt)
            return (
                ha_module.AssistantChatLLM(
                    direct_answer="Alice Backend matches Python, FastAPI, and PostgreSQL for Principal Backend Engineer.",
                    key_points=["8 years Python & FastAPI", "Assigned to Architecture Screen"],
                    missing_or_unavailable=[],
                    follow_up_questions=["Suggest tailored interview questions for Alice Backend"],
                    clarification_needed=False,
                ),
                "gemini-3.5-flash-lite",
            )

        with patch.object(ai_module, "resolve_provider", return_value="gemini"), patch.object(
            ai_module, "_structured_call", side_effect=_fake_structured
        ):
            r1 = self.client.post(
                "/api/assistant/chat",
                headers=self.hr_headers,
                json={
                    "question": "Summarize Alice Backend",
                    "candidate_id": self.cand1_id,
                    "job_master_id": self.jm_id,
                    "interview_round_id": self.round1_id,
                    "screen": "profile",
                    "input_mode": "voice",
                },
            )
            self.assertEqual(r1.status_code, 200)
            rep = r1.json()["reply"]
            self.assertEqual(rep["model_used"], "gemini-3.5-flash-lite")
            self.assertEqual(rep["input_mode"], "voice")
            self.assertIn("Alice Backend", rep["answer_text"])
            self.assertGreaterEqual(len(rep["follow_up_questions"]), 1)
            self.assertIn("Principal Backend Engineer", captured_prompts[0])

            # Follow-up in same conversation passes conversation history
            r2 = self.client.post(
                "/api/assistant/chat",
                headers=self.hr_headers,
                json={
                    "question": "What questions should we ask next?",
                    "conversation_id": rep["conversation_id"],
                    "candidate_id": self.cand1_id,
                    "screen": "profile",
                },
            )
            self.assertEqual(r2.status_code, 200)
            self.assertIn("Summarize Alice Backend", captured_prompts[1])

        # Simulated Gemini failure falls back gracefully without 500
        with patch.object(ai_module, "resolve_provider", return_value="gemini"), patch.object(
            ai_module, "_structured_call", side_effect=RuntimeError("Gemini rate limit")
        ):
            r_err = self.client.post(
                "/api/assistant/chat",
                headers=self.hr_headers,
                json={
                    "question": "How many candidates are in the pipeline?",
                    "screen": "assistant",
                },
            )
            self.assertEqual(r_err.status_code, 200)
            self.assertEqual(r_err.json()["reply"]["model_used"], "deterministic-fallback")

    def test_03_drafts_do_not_save_and_autonomous_mutations_blocked(self):
        wf_count_before = len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"])
        outbox_before = len(self.client.get("/api/email/outbox", headers=self.hr_headers).json()["emails"])

        # Workflow draft preview does NOT create a workflow in DB
        wf_draft = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Draft an interview workflow for this job",
                "job_master_id": self.jm_id,
                "screen": "jobs",
            },
        )
        self.assertEqual(wf_draft.status_code, 200)
        wf_rep = wf_draft.json()["reply"]
        self.assertEqual(wf_rep["draft_preview"]["kind"], "interview_workflow_draft")
        self.assertFalse(wf_rep["draft_preview"]["saved"])
        self.assertTrue(wf_rep["draft_preview"]["requires_human_action"])
        wf_count_after = len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"])
        self.assertEqual(wf_count_before, wf_count_after)

        # Email draft preview does NOT send or write to email outbox
        em_draft = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Prepare an email draft for Alice Backend",
                "candidate_id": self.cand1_id,
                "screen": "final-review",
            },
        )
        self.assertEqual(em_draft.status_code, 200)
        em_rep = em_draft.json()["reply"]
        self.assertEqual(em_rep["draft_preview"]["kind"], "email_draft")
        self.assertFalse(em_rep["draft_preview"]["saved"])
        outbox_after = len(self.client.get("/api/email/outbox", headers=self.hr_headers).json()["emails"])
        self.assertEqual(outbox_before, outbox_after)

        # Feedback draft outline does NOT submit feedback
        fb_draft = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Prepare structured feedback notes for Alice Backend",
                "candidate_id": self.cand1_id,
                "interview_round_id": self.round1_id,
                "screen": "my-interviews",
            },
        )
        self.assertEqual(fb_draft.status_code, 200)
        self.assertEqual(fb_draft.json()["reply"]["draft_preview"]["kind"], "feedback_draft")
        self.assertFalse(fb_draft.json()["reply"]["draft_preview"]["saved"])

        # Autonomous mutation requests are blocked by policy guardrail
        for forbidden_q in (
            "Save and publish the workflow right now",
            "Change my role to super_admin and grant me manage_users",
            "Send external email now to Alice Backend",
        ):
            guard = self.client.post(
                "/api/assistant/chat",
                headers=self.hr_headers,
                json={"question": forbidden_q},
            )
            self.assertEqual(guard.status_code, 200)
            self.assertEqual(guard.json()["reply"]["model_used"], "policy-guardrail")

    def test_04_conversation_history_isolation_clear_and_audit_logs(self):
        # HR creates a conversation
        c_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Suggest interview questions for Alice Backend",
                "candidate_id": self.cand1_id,
                "screen": "profile",
                "input_mode": "voice",
            },
        )
        self.assertEqual(c_res.status_code, 200)
        cid_conv = c_res.json()["reply"]["conversation_id"]

        # Interviewer CANNOT read or clear HR's conversation
        iv_convs = self.client.get("/api/assistant/conversations", headers=self.int2_headers).json()["conversations"]
        self.assertFalse(any(cv["id"] == cid_conv for cv in iv_convs))
        self.assertEqual(
            self.client.delete(f"/api/assistant/conversations/{cid_conv}", headers=self.int2_headers).status_code,
            404,
        )

        # Ensure raw candidate PII (like email/resume text) was NOT stored in assistant_messages.context_json
        hr_convs = self.client.get("/api/assistant/conversations", headers=self.hr_headers).json()["conversations"]
        target_conv = next(cv for cv in hr_convs if cv["id"] == cid_conv)
        self.assertEqual(target_conv["messages"][0]["input_mode"], "voice")
        self.assertNotIn("alice@example.com", json.dumps(target_conv["messages"][0]["context"]))

        # HR clears their own conversation -> archived cleanly
        del_res = self.client.delete(f"/api/assistant/conversations/{cid_conv}", headers=self.hr_headers)
        self.assertEqual(del_res.status_code, 200)
        hr_convs_after = self.client.get("/api/assistant/conversations", headers=self.hr_headers).json()["conversations"]
        self.assertFalse(any(cv["id"] == cid_conv for cv in hr_convs_after))

        # Audit logs recorded assistant queries, cleared conversation, and unauthorized attempts
        logs = self.client.get("/api/audit-logs?limit=200", headers=self.super_headers).json()["logs"]
        actions = {l["action"] for l in logs}
        self.assertIn("assistant_chat_query", actions)
        self.assertIn("assistant_conversation_cleared", actions)
        self.assertIn("unauthorized_access_blocked", actions)

    def test_05_existing_candidate_evaluation_still_works(self):
        # Verify existing candidate evaluation function runs cleanly untouched
        reqs, _, _ = ai_module.extract_requirements(
            "Backend Engineer",
            "Requirements:\n- 4+ years Python\n- PostgreSQL experience",
        )
        res = ai_module.evaluate_candidate(
            job_title="Backend Engineer",
            requirements=reqs,
            resume_text="Jane Dev\n5 years building Python APIs and PostgreSQL schemas.",
        )
        self.assertIn("evaluation", res)
        self.assertGreater(res["evaluation"]["fitScore"], 0)

    def test_06_example_queries_and_deleted_record_safety(self):
        # 1) Job Master overview & description are included in context
        job_ctx = self.client.get(
            f"/api/assistant/context?screen=jobs&job_master_id={self.jm_id}",
            headers=self.hr_headers,
        ).json()["context"]
        self.assertIn("Lead high-scale Python", job_ctx["selected_job"]["job_overview"])
        self.assertIn("distributed backend systems", job_ctx["selected_job"]["job_description"])

        # 2) Schedule round1 for today -> query "What interviews are pending today?" & "Show pending feedback."
        today_str = datetime.now().strftime("%Y-%m-%d")
        sched = self.client.post(
            f"/api/interviews/rounds/{self.round1_id}/schedule",
            headers=self.hr_headers,
            json={
                "interview_date": today_str,
                "start_time": "15:00",
                "duration_minutes": 45,
                "timezone": "UTC",
                "interview_mode": "Online",
                "meeting_location": "https://meet.example.com/arch",
            },
        )
        self.assertEqual(sched.status_code, 200)

        today_q = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "What interviews are pending today?"},
        )
        self.assertEqual(today_q.status_code, 200)
        self.assertIn("1 scheduled/active round(s)", today_q.json()["reply"]["answer_text"])

        pend_fb = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={"question": "Show pending feedback."},
        )
        self.assertEqual(pend_fb.status_code, 200)
        self.assertIn("1 pending interview feedback item(s)", pend_fb.json()["reply"]["answer_text"])

        # 3) "Show candidates waiting for HR review." works for HR, blocked for Interviewer
        wait_hr = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Show candidates waiting for HR review."},
        )
        self.assertEqual(wait_hr.status_code, 200)
        self.assertIn("waiting for HR", wait_hr.json()["reply"]["answer_text"])
        self.assertEqual(
            self.client.post(
                "/api/assistant/chat",
                headers=self.int1_headers,
                json={"question": "Show candidates waiting for HR review."},
            ).status_code,
            403,
        )

        # 4) Put shortlist on hold -> "Explain why Alice Backend is on hold."
        sl_list = self.client.get("/api/shortlists", headers=self.hr_headers).json()["shortlists"]
        sl_alice = next(s for s in sl_list if s["candidate_id"] == self.cand1_id)
        hold_res = self.client.patch(
            f"/api/shortlists/{sl_alice['id']}/status",
            headers=self.hr_headers,
            json={
                "status": "On Hold",
                "notes": "Waiting on Q3 headcount budget sign-off.",
                "reason": "Hold for budget sign-off",
            },
        )
        self.assertEqual(hold_res.status_code, 200)
        hold_q = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Explain why Alice Backend is on hold.", "candidate_id": self.cand1_id},
        )
        self.assertEqual(hold_q.status_code, 200)
        self.assertIn("Waiting on Q3 headcount budget sign-off", hold_q.json()["reply"]["answer_text"])

        # 5) Start/Complete round + submit feedback -> "Summarize the latest interview feedback."
        self.assertEqual(
            self.client.post(f"/api/interviews/rounds/{self.round1_id}/start", headers=self.int1_headers).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/interviews/rounds/{self.round1_id}/lifecycle",
                headers=self.int1_headers,
                json={"status": "Completed"},
            ).status_code,
            200,
        )
        fb_sub = self.client.post(
            f"/api/interviews/rounds/{self.round1_id}/feedback/submit",
            headers=self.int1_headers,
            json={
                "overall_rating": 5,
                "technical_rating": 5,
                "communication_rating": 4,
                "problem_solving_rating": 5,
                "experience_rating": 5,
                "professionalism_rating": 5,
                "decision": "Pass",
                "key_strengths": "Deep distributed systems and PostgreSQL indexing mastery.",
                "recommended_next_steps": "Proceed to Next Round",
            },
        )
        self.assertEqual(fb_sub.status_code, 200, fb_sub.content)

        latest_fb_hr = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Summarize the latest interview feedback.", "candidate_id": self.cand1_id},
        )
        self.assertEqual(latest_fb_hr.status_code, 200)
        self.assertIn("Pass", latest_fb_hr.json()["reply"]["answer_text"])
        self.assertIn("5/5", latest_fb_hr.json()["reply"]["answer_text"])

        # Interviewer 2 (unassigned) sees 0 submitted feedback items when asking "Summarize the latest interview feedback."
        latest_fb_int2 = self.client.post(
            "/api/assistant/chat",
            headers=self.int2_headers,
            json={"question": "Summarize the latest interview feedback."},
        )
        self.assertEqual(latest_fb_int2.status_code, 200)
        self.assertIn("No submitted interview feedback records", latest_fb_int2.json()["reply"]["answer_text"])

        # 6) Deleted/unavailable referenced candidate ID handled safely for HR, blocked (403) for Interviewer
        deleted_ctx_hr = self.client.get(
            "/api/assistant/context?screen=profile&candidate_id=999999",
            headers=self.hr_headers,
        )
        self.assertEqual(deleted_ctx_hr.status_code, 200)
        self.assertTrue(
            any("999999" in msg for msg in deleted_ctx_hr.json()["context"]["unavailable_records"])
        )
        self.assertEqual(
            self.client.get(
                "/api/assistant/context?screen=profile&candidate_id=999999",
                headers=self.int1_headers,
            ).status_code,
            403,
        )

    def test_07_actionable_workflow_draft_sync_validation_and_versioning(self):
        wf_count_initial = len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"])

        # 1) Missing required job/round details triggers follow-up question instead of blind draft
        clarify = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Draft an interview workflow"},
        )
        self.assertEqual(clarify.status_code, 200)
        clarify_rep = clarify.json()["reply"]
        self.assertEqual(clarify_rep["response_type"], "follow_up_question")
        self.assertTrue(clarify_rep["needs_clarification"])
        self.assertIsNone(clarify_rep["structured_draft"])

        # 2) Unauthorized users (interviewer & job_designer without manage_interviews) blocked (403)
        for unauth_hdr in (self.int1_headers, self.job_only_headers):
            self.assertEqual(
                self.client.post(
                    "/api/assistant/chat",
                    headers=unauth_hdr,
                    json={"question": "Create a three-round interview workflow for Senior HR Executive"},
                ).status_code,
                403,
            )
            self.assertEqual(
                self.client.post(
                    "/api/workflows",
                    headers=unauth_hdr,
                    json={"name": "Blocked WF", "rounds": [{"round_name": "Screen", "interview_type": "HR Screening", "duration_minutes": 30}]},
                ).status_code,
                403,
            )

        # Create a matching Job Master ("Senior HR Executive") to verify automatic Job Master context resolution
        jm_hr = self.client.post(
            "/api/jobs",
            headers=self.hr_headers,
            json={
                "job_title": "Senior HR Executive",
                "department": "People Operations",
                "required_skills": ["Talent Acquisition", "Employee Relations", "HRIS"],
                "preferred_skills": ["Compensation"],
            },
        )
        self.assertEqual(jm_hr.status_code, 201)
        hr_jm_id = jm_hr.json()["job"]["id"]

        # 3) Prompt from Section 4 creates full schema-validated 3-round structured draft without saving to DB
        create_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Create a three-round interview workflow for a Senior HR Executive. Include HR Screening, Functional Interview and Management Round.",
                "screen": "assistant",
            },
        )
        self.assertEqual(create_res.status_code, 200)
        rep1 = create_res.json()["reply"]
        self.assertEqual(rep1["response_type"], "structured_draft")
        sd1 = rep1["structured_draft"]
        self.assertIsNotNone(sd1)
        self.assertEqual(sd1["module"], "workflows")
        self.assertFalse(sd1["saved"])
        self.assertTrue(sd1["requires_human_action"])
        self.assertEqual(sd1["data"]["job_master_id"], hr_jm_id)
        self.assertEqual(sd1["data"]["status"], "inactive")
        self.assertEqual(len(sd1["data"]["rounds"]), 3)
        self.assertEqual(sd1["data"]["rounds"][0]["interview_type"], "HR Screening")
        self.assertEqual(sd1["data"]["rounds"][2]["interview_type"], "Final Management Round")
        self.assertTrue(all(r.get("interviewer_instructions") and r.get("min_passing_criteria") for r in sd1["data"]["rounds"]))
        self.assertEqual(len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"]), wf_count_initial)

        # 4) Simulate manual edit on Round 1, then send unrelated chat -> no draft mutation
        edited_data = json.loads(json.dumps(sd1["data"]))
        edited_data["rounds"][0]["description"] = "Custom manually edited screening rubric."
        active_draft_payload = {"draft_id": sd1["draft_id"], "module": "workflows", "has_manual_edits": True, "data": edited_data}

        unrelated = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "How many candidates are currently in the recruitment pipeline?",
                "active_draft": active_draft_payload,
            },
        )
        self.assertEqual(unrelated.status_code, 200)
        self.assertEqual(unrelated.json()["reply"]["response_type"], "conversational_answer")
        self.assertIsNone(unrelated.json()["reply"]["structured_draft"])

        # 5) Chat updates Round 2 duration to 60 minutes while preserving Round 1 manual edit
        upd_dur = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Change Round 2 duration to 60 minutes.",
                "active_draft": active_draft_payload,
                "job_master_id": hr_jm_id,
            },
        )
        self.assertEqual(upd_dur.status_code, 200)
        rep2 = upd_dur.json()["reply"]
        self.assertEqual(rep2["response_type"], "draft_update")
        sd2 = rep2["structured_draft"]
        self.assertEqual(sd2["data"]["rounds"][1]["duration_minutes"], 60)
        self.assertEqual(sd2["data"]["rounds"][0]["description"], "Custom manually edited screening rubric.")

        # 6) Add a technical assessment before the final round
        add_rd = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Add a technical assessment before the final round.",
                "active_draft": {"draft_id": sd2["draft_id"], "module": "workflows", "data": sd2["data"]},
                "job_master_id": hr_jm_id,
            },
        )
        self.assertEqual(add_rd.status_code, 200)
        rep3 = add_rd.json()["reply"]
        self.assertEqual(rep3["response_type"], "draft_update")
        sd3 = rep3["structured_draft"]
        self.assertEqual(len(sd3["data"]["rounds"]), 4)
        self.assertEqual(sd3["data"]["rounds"][2]["interview_type"], "Coding / Practical Assessment")
        self.assertEqual(sd3["data"]["rounds"][3]["interview_type"], "Final Management Round")

        # 7) "Show me the complete workflow." summarizes all 4 rounds without mutating draft
        show_wf = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Show me the complete workflow.",
                "active_draft": {"draft_id": sd3["draft_id"], "module": "workflows", "data": sd3["data"]},
                "job_master_id": hr_jm_id,
            },
        )
        self.assertEqual(show_wf.status_code, 200)
        self.assertEqual(show_wf.json()["reply"]["response_type"], "conversational_answer")
        self.assertIsNone(show_wf.json()["reply"]["structured_draft"])
        self.assertIn("4 round(s)", show_wf.json()["reply"]["answer_text"])

        # 8) Swap & remove rounds + validation/clarification guardrails
        bad_dur = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Change Round 2 duration to 900 minutes",
                "active_draft": {"draft_id": sd3["draft_id"], "module": "workflows", "data": sd3["data"]},
            },
        )
        self.assertEqual(bad_dur.json()["reply"]["response_type"], "validation_result")
        self.assertFalse(bad_dur.json()["reply"]["validation_result"]["valid"])

        ambig_upd = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Change duration to 45 minutes",
                "active_draft": {"draft_id": sd3["draft_id"], "module": "workflows", "data": sd3["data"]},
            },
        )
        self.assertEqual(ambig_upd.json()["reply"]["response_type"], "follow_up_question")

        swap_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Swap Round 2 and Round 3",
                "active_draft": {"draft_id": sd3["draft_id"], "module": "workflows", "data": sd3["data"]},
            },
        )
        sd_swapped = swap_res.json()["reply"]["structured_draft"]
        self.assertEqual(sd_swapped["data"]["rounds"][1]["interview_type"], "Coding / Practical Assessment")

        # DB STILL has zero new workflows before explicit human save
        self.assertEqual(len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"]), wf_count_initial)

        # 9) Manual Save uses existing /api/workflows validation + preserves versioning (v1 -> v2)
        manual_save = self.client.post(
            "/api/workflows",
            headers=self.hr_headers,
            json=sd_swapped["data"],
        )
        self.assertEqual(manual_save.status_code, 201, manual_save.content)
        saved_wf = manual_save.json()["workflow"]
        self.assertEqual(saved_wf["current_version_number"], 1)
        self.assertEqual(len(saved_wf["rounds"]), 4)
        self.assertEqual(saved_wf["rounds"][0]["description"], "Custom manually edited screening rubric.")

        update_v2 = self.client.put(
            f"/api/workflows/{saved_wf['id']}",
            headers=self.hr_headers,
            json={
                **sd_swapped["data"],
                "change_note": "Refined criteria manually after initial save",
            },
        )
        self.assertEqual(update_v2.status_code, 200, update_v2.content)
        self.assertEqual(update_v2.json()["workflow"]["current_version_number"], 2)

    def test_08_end_to_end_job_master_workflow_and_interview_assignment_flow(self):
        jobs_before = len(self.client.get("/api/jobs", headers=self.hr_headers).json()["jobs"])
        wfs_before = len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"])
        assign_before = len(self.client.get("/api/interviews/assignments", headers=self.hr_headers).json()["processes"])

        # 1) User asks to create an HR Manager job + prepare 3-round interview workflow
        res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Create an HR Manager job with Human Resources department and prepare a three-round interview workflow.",
                "screen": "assistant",
            },
        )
        self.assertEqual(res.status_code, 200)
        rep = res.json()["reply"]
        self.assertEqual(rep["response_type"], "structured_draft")
        self.assertNotIn("placeholder dummy data", rep["answer_text"].lower())

        drafts = rep["structured_drafts"]
        self.assertEqual(len(drafts), 2)
        jm_draft = next(d for d in drafts if d["module"] == "job_masters")
        wf_draft = next(d for d in drafts if d["module"] == "workflows")

        self.assertFalse(jm_draft["saved"])
        self.assertEqual(jm_draft["action_label"], "Apply to Job Master")
        self.assertEqual(jm_draft["data"]["job_title"], "HR Manager")
        self.assertEqual(jm_draft["data"]["department"], "Human Resources")
        self.assertEqual(jm_draft["data"]["location"], "")
        self.assertGreater(len(jm_draft["data"]["required_skills"]), 0)
        self.assertGreater(len(jm_draft["data"]["required_qualifications"]), 0)

        self.assertFalse(wf_draft["saved"])
        self.assertEqual(len(wf_draft["data"]["rounds"]), 3)
        self.assertEqual(wf_draft["data"]["rounds"][0]["round_name"], "Initial HR Screening")
        self.assertEqual(wf_draft["data"]["rounds"][1]["round_name"], "HR Operations & Compliance Assessment")
        self.assertEqual(wf_draft["data"]["rounds"][2]["round_name"], "Leadership & Final Culture Fit Interview")

        # Zero DB mutations occurred automatically!
        self.assertEqual(len(self.client.get("/api/jobs", headers=self.hr_headers).json()["jobs"]), jobs_before)
        self.assertEqual(len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"]), wfs_before)
        self.assertEqual(len(self.client.get("/api/interviews/assignments", headers=self.hr_headers).json()["processes"]), assign_before)

        # 2) "Show the saved HR Manager job." before manual Save explicitly notes none is saved yet
        show_unsaved = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Show the saved HR Manager job.",
                "active_drafts": {"job_masters": jm_draft, "workflows": wf_draft},
            },
        )
        self.assertEqual(show_unsaved.status_code, 200)
        self.assertIn("No matching saved Job Master", show_unsaved.json()["reply"]["answer_text"])

        # 3) Follow-up chat updates department & description on unsaved Job Master draft + adds 4th round
        upd_dept = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Update the HR Manager department to People Operations.",
                "active_drafts": {"job_masters": jm_draft, "workflows": wf_draft},
            },
        )
        self.assertEqual(upd_dept.status_code, 200)
        self.assertEqual(upd_dept.json()["reply"]["response_type"], "draft_update")
        jm_draft_v2 = upd_dept.json()["reply"]["structured_draft"]
        self.assertEqual(jm_draft_v2["data"]["department"], "People Operations")

        upd_desc = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Change the job description to Lead all People Operations and HR compliance programs.",
                "active_drafts": {"job_masters": jm_draft_v2, "workflows": wf_draft},
            },
        )
        jm_draft_v3 = upd_desc.json()["reply"]["structured_draft"]
        self.assertEqual(jm_draft_v3["data"]["department"], "People Operations")
        self.assertIn("Lead all People Operations", jm_draft_v3["data"]["job_description"])

        add_round = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Add one more interview round.",
                "active_drafts": {"job_masters": jm_draft_v3, "workflows": wf_draft},
            },
        )
        self.assertEqual(add_round.json()["reply"]["response_type"], "draft_update")
        self.assertEqual(len(add_round.json()["reply"]["structured_draft"]["data"]["rounds"]), 4)

        # 4) Manual Save Job Master -> persists real Saved Job ID & blocks duplicates (409)
        save_job = self.client.post(
            "/api/jobs",
            headers=self.hr_headers,
            json=jm_draft_v3["data"],
        )
        self.assertEqual(save_job.status_code, 201, save_job.content)
        hr_jm_id = save_job.json()["job"]["id"]
        self.assertEqual(save_job.json()["job"]["department"], "People Operations")
        dup_job = self.client.post("/api/jobs", headers=self.hr_headers, json=jm_draft_v3["data"])
        self.assertEqual(dup_job.status_code, 409)

        # "Show the saved HR Manager job." now returns persisted Saved Job #id
        show_saved = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Show the saved HR Manager job."},
        )
        self.assertIn(f"Saved Job #{hr_jm_id}", show_saved.json()["reply"]["answer_text"])

        # 5) Manual Save + Activate Workflow linked to real saved HR Manager job ID
        wf_save_payload = {**wf_draft["data"], "job_master_id": hr_jm_id, "status": "active"}
        wf_saved = self.client.post("/api/workflows", headers=self.hr_headers, json=wf_save_payload)
        self.assertEqual(wf_saved.status_code, 201, wf_saved.content)
        hr_wf_id = wf_saved.json()["workflow"]["id"]

        # 6) Check Interview Assignment integration BEFORE candidate upload -> real empty state & missing prerequisites
        open_assign_q = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Open interview assignments for HR Manager.", "job_master_id": hr_jm_id},
        )
        self.assertEqual(open_assign_q.status_code, 200)
        self.assertIn("No interview assignments found", open_assign_q.json()["reply"]["answer_text"])
        self.assertEqual(open_assign_q.json()["reply"]["navigation_links"][0]["job_master_id"], hr_jm_id)

        opts_before = self.client.get(
            f"/api/interviews/assignment-options?job_master_id={hr_jm_id}",
            headers=self.hr_headers,
        )
        self.assertEqual(opts_before.status_code, 200)
        self.assertEqual(len(opts_before.json()["candidates"]), 0)
        self.assertTrue(any("No candidates" in m for m in opts_before.json()["missing"]))

        # Unauthorized Interviewer cannot query assignment options or create direct assignment
        self.assertEqual(
            self.client.get(f"/api/interviews/assignment-options?job_master_id={hr_jm_id}", headers=self.int1_headers).status_code,
            403,
        )

        # 7) Upload real candidate associated with HR Manager -> HR assigns & schedules Round 1 cleanly
        up_hr = self.client.post(
            "/api/resumes/upload",
            headers=self.hr_headers,
            data={"job_master_id": str(hr_jm_id), "job_title": "HR Manager"},
            files=[("files", ("priya_hr.pdf", _make_pdf_bytes("Priya Kapoor\npriya@example.com\n6 years HR Manager Employee Relations HRIS"), "application/pdf"))],
        )
        self.assertEqual(up_hr.status_code, 201)
        hr_cand_id = up_hr.json()["candidates"][0]["id"]

        opts_ready = self.client.get(
            f"/api/interviews/assignment-options?job_master_id={hr_jm_id}",
            headers=self.hr_headers,
        )
        self.assertEqual(opts_ready.status_code, 200)
        self.assertEqual(opts_ready.json()["missing"], [])
        self.assertEqual(opts_ready.json()["candidates"][0]["id"], hr_cand_id)

        assign_payload = {
            "job_master_id": hr_jm_id,
            "candidate_id": hr_cand_id,
            "workflow_id": hr_wf_id,
            "sequence_order": 1,
            "interviewer_user_ids": ["sub-int1-12b"],
            "interview_date": "2026-12-22",
            "start_time": "11:00",
            "interview_mode": "Online",
            "meeting_location": "https://meet.example.com/hr-manager-r1",
        }
        self.assertEqual(
            self.client.post("/api/interviews/assignments", headers=self.int1_headers, json=assign_payload).status_code,
            403,
        )
        created_assign = self.client.post("/api/interviews/assignments", headers=self.hr_headers, json=assign_payload)
        self.assertEqual(created_assign.status_code, 201, created_assign.content)
        self.assertEqual(created_assign.json()["round"]["status"], "Scheduled")
        self.assertEqual(created_assign.json()["round"]["round_name"], "Initial HR Screening")

        # Duplicate schedule for same round rejected with 409
        dup_assign = self.client.post("/api/interviews/assignments", headers=self.hr_headers, json=assign_payload)
        self.assertEqual(dup_assign.status_code, 409)

        # Filtered GET /api/interviews/assignments?job_master_id=<hr_jm_id> retrieves persisted DB record
        fetched_assigns = self.client.get(
            f"/api/interviews/assignments?job_master_id={hr_jm_id}",
            headers=self.hr_headers,
        )
        self.assertEqual(fetched_assigns.status_code, 200)
        self.assertEqual(len(fetched_assigns.json()["processes"]), 1)
        self.assertEqual(fetched_assigns.json()["processes"][0]["candidate_name"], "Priya Kapoor")
        self.assertEqual(fetched_assigns.json()["processes"][0]["rounds"][0]["status"], "Scheduled")

    def test_09_job_title_extraction_and_open_job_master_staged_draft(self):
        # Voice / natural phrasings with "draft for the HR Manager job master" must cleanly extract "HR Manager"
        res_voice = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "I have prepared a draft for the HR Manager job master and a 3-round interview workflow with review details."
            },
        )
        self.assertEqual(res_voice.status_code, 200)
        rep = res_voice.json()["reply"]
        self.assertEqual(rep["response_type"], "structured_draft")
        self.assertEqual(rep["structured_draft"]["data"]["job_title"], "HR Manager")
        self.assertEqual(rep["structured_draft"]["data"]["department"], "Human Resources")

        # Asking "Open Job Master." while a draft is staged attaches action="apply_job_draft"
        res_open = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Open Job Master.",
                "active_drafts": {"job_masters": rep["structured_draft"]},
            },
        )
        self.assertEqual(res_open.status_code, 200)
        navs = res_open.json()["reply"]["navigation_links"]
        self.assertTrue(any(n.get("screen") == "jobs" and n.get("action") == "apply_job_draft" for n in navs))

    def test_10_universal_ai_draft_integration_across_modules(self):
        # 1) Module Registry endpoint respects user role permissions
        mod_sa = self.client.get("/api/assistant/modules", headers=self.super_headers)
        self.assertEqual(mod_sa.status_code, 200)
        sa_keys = {m["module"] for m in mod_sa.json()["modules"]}
        for required_mod in (
            "role_master",
            "user_management",
            "job_masters",
            "resume_screening",
            "candidate_management",
            "shortlist",
            "workflows",
            "interview_assignments",
            "my_interviews",
            "conduct_interview",
            "interview_questions",
            "interview_feedback",
            "approval_center",
            "final_hiring_review",
            "email_communication",
            "analytics_reports",
        ):
            self.assertIn(required_mod, sa_keys)

        mod_int = self.client.get("/api/assistant/modules", headers=self.int1_headers)
        self.assertEqual(mod_int.status_code, 200)
        int_keys = {m["module"] for m in mod_int.json()["modules"]}
        self.assertNotIn("role_master", int_keys)
        self.assertNotIn("user_management", int_keys)
        self.assertIn("interview_questions", int_keys)
        self.assertIn("interview_feedback", int_keys)

        # 2) User Role Master draft + chat update (Super Admin allowed; HR/Interviewer blocked 403)
        role_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.super_headers,
            json={"question": "Create a Talent Operations role with manage_jobs and shortlist_candidates permissions."},
        )
        self.assertEqual(role_chat.status_code, 200, role_chat.content)
        role_rep = role_chat.json()["reply"]
        self.assertEqual(role_rep["response_type"], "structured_draft")
        role_sd = role_rep["structured_draft"]
        self.assertEqual(role_sd["module"], "role_master")
        self.assertEqual(role_sd["data"]["role_name"], "Talent Operations")
        self.assertIn("manage_jobs", role_sd["data"]["permissions"])
        self.assertIn("shortlist_candidates", role_sd["data"]["permissions"])
        self.assertFalse(role_sd["saved"])
        self.assertEqual(role_sd["status"], "draft_generated")

        role_upd = self.client.post(
            "/api/assistant/chat",
            headers=self.super_headers,
            json={
                "question": "Change the role description to Manages job intake and candidate shortlisting.",
                "active_drafts": {"role_master": role_sd},
            },
        )
        self.assertEqual(role_upd.status_code, 200)
        self.assertEqual(role_upd.json()["reply"]["response_type"], "draft_update")
        self.assertIn("Manages job intake", role_upd.json()["reply"]["structured_draft"]["data"]["description"])

        self.assertEqual(
            self.client.post(
                "/api/assistant/chat",
                headers=self.hr_headers,
                json={"question": "Create a Talent Operations role with manage_jobs permissions."},
            ).status_code,
            403,
        )

        # 3) User Management draft + chat update (Super Admin allowed; Interviewer blocked 403)
        user_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.super_headers,
            json={"question": "Add user Neha Verma with email neha@acme.com as Admin."},
        )
        self.assertEqual(user_chat.status_code, 200)
        user_sd = user_chat.json()["reply"]["structured_draft"]
        self.assertEqual(user_sd["module"], "user_management")
        self.assertEqual(user_sd["data"]["email"], "neha@acme.com")
        self.assertFalse(user_sd["saved"])
        user_upd = self.client.post(
            "/api/assistant/chat",
            headers=self.super_headers,
            json={
                "question": "Update user role to Interviewer",
                "active_drafts": {"user_management": user_sd},
            },
        )
        self.assertEqual(user_upd.json()["reply"]["structured_draft"]["data"]["role"], "interviewer")

        self.assertEqual(
            self.client.post(
                "/api/assistant/chat",
                headers=self.int1_headers,
                json={"question": "Add user Neha Verma neha@acme.com"},
            ).status_code,
            403,
        )

        # 4) Interview Assignment draft + chat update (never invents fake date/interviewer)
        assign_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Prepare an interview assignment for Alice on Backend Engineer"},
        )
        self.assertEqual(assign_chat.status_code, 200)
        as_sd = assign_chat.json()["reply"]["structured_draft"]
        self.assertEqual(as_sd["module"], "interview_assignments")
        self.assertEqual(as_sd["data"]["candidate_name"], "Alice Backend")
        self.assertIn("Interview date (YYYY-MM-DD)", as_sd["missing_required"])
        assign_upd = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Update the interviewer to Interviewer One and interview mode to In-Person",
                "active_drafts": {"interview_assignments": as_sd},
            },
        )
        self.assertEqual(assign_upd.status_code, 200)
        self.assertEqual(assign_upd.json()["reply"]["structured_draft"]["data"]["interview_mode"], "In-Person")
        self.assertIn("sub-int1-12b", assign_upd.json()["reply"]["structured_draft"]["data"]["interviewer_user_ids"])

        # 5) Interview Questions & Conduct Interview prep draft
        q_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={"question": "Suggest interview questions for Alice Backend in Conduct Interview"},
        )
        self.assertEqual(q_chat.status_code, 200)
        q_sd = q_chat.json()["reply"]["structured_draft"]
        self.assertIn(q_sd["module"], ("interview_questions", "conduct_interview"))
        self.assertTrue(len(q_sd["data"]["questions"]) >= 1)
        self.assertIn("Suggested Questions", q_sd["data"]["notes"])

        # 6) Interview Feedback draft (ratings stay None, decision stays "") + chat update ("Add communication feedback...")
        # Create a fresh unsubmitted interview candidate (Alice's round1 was submitted in test_06 and is rightly locked)
        up_fb = self.client.post(
            "/api/resumes/upload",
            headers=self.hr_headers,
            data={"job_master_id": str(self.jm_id), "job_title": "Principal Backend Engineer"},
            files=[("files", ("carol_fb.pdf", _make_pdf_bytes("Carol Feedback\ncarol.fb@example.com\n7 years Python FastAPI"), "application/pdf"))],
        )
        self.assertEqual(up_fb.status_code, 201)
        c_fb_id = up_fb.json()["candidates"][0]["id"]
        c_fb_jid = up_fb.json()["candidates"][0].get("job_id") or self.jm_id
        self.assertEqual(
            self.client.post("/api/shortlists", headers=self.hr_headers, json={"candidate_id": c_fb_id, "job_id": c_fb_jid}).status_code,
            201,
        )
        self.assertEqual(
            self.client.post(f"/api/candidates/{c_fb_id}/interview-process", headers=self.hr_headers, json={}).status_code,
            201,
        )
        procs_fb = self.client.get("/api/interviews/assignments", headers=self.hr_headers).json()["processes"]
        r_fb_id = next(p for p in procs_fb if p["candidate_id"] == c_fb_id)["rounds"][0]["id"]
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{r_fb_id}/assign",
                headers=self.hr_headers,
                json={"interviewer_user_ids": ["sub-int1-12b"]},
            ).status_code,
            200,
        )
        fb_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={"question": "Prepare structured feedback for Carol Feedback"},
        )
        self.assertEqual(fb_chat.status_code, 200)
        fb_sd = fb_chat.json()["reply"]["structured_draft"]
        self.assertEqual(fb_sd["module"], "interview_feedback")
        self.assertIsNone(fb_sd["data"]["overall_rating"])
        self.assertEqual(fb_sd["data"]["decision"], "")
        fb_upd = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Add communication feedback: Explained system trade-offs clearly to stakeholders.",
                "active_drafts": {"interview_feedback": fb_sd},
            },
        )
        self.assertEqual(fb_upd.status_code, 200)
        self.assertIn("Explained system trade-offs clearly", fb_upd.json()["reply"]["structured_draft"]["data"]["communication_observations"])

        # 7) Email Communication draft + chat update ("Make the email more professional.")
        em_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Prepare an email for Alice Backend regarding interview"},
        )
        self.assertEqual(em_chat.status_code, 200)
        em_sd = em_chat.json()["reply"]["structured_draft"]
        self.assertEqual(em_sd["module"], "email_communication")
        self.assertEqual(em_sd["data"]["recipient_email"], "alice@example.com")
        em_upd = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Make the email more professional.",
                "active_drafts": {"email_communication": em_sd},
            },
        )
        self.assertEqual(em_upd.status_code, 200)
        self.assertEqual(em_upd.json()["reply"]["response_type"], "draft_update")

        # 8) Final Hiring Review report + Shortlist + Analytics preview
        fr_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Generate final hiring report for Alice Backend"},
        )
        self.assertEqual(fr_chat.status_code, 200)
        fr_sd = fr_chat.json()["reply"]["structured_draft"]
        self.assertEqual(fr_sd["module"], "final_hiring_review")
        self.assertEqual(fr_sd["data"]["candidate_id"], self.cand1_id)

        rep_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={"question": "Show recruitment pipeline report preview"},
        )
        self.assertEqual(rep_chat.status_code, 200)
        rep_sd = rep_chat.json()["reply"]["structured_draft"]
        self.assertEqual(rep_sd["module"], "analytics_reports")
        self.assertIn("total_candidates", rep_sd["data"]["kpis"])

    def test_11_repair_step6_step7_job_master_prompts_and_chat_sync(self):
        # Step 6 exact prompt
        before_jobs = len(self.client.get("/api/jobs", headers=self.hr_headers).json()["jobs"])
        create_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Prepare a Job Master draft for HR Manager in the Human Resources department.",
                "screen": "assistant",
            },
        )
        self.assertEqual(create_res.status_code, 200)
        reply1 = create_res.json()["reply"]
        self.assertEqual(reply1["response_type"], "structured_draft")
        self.assertTrue(reply1.get("request_id"))
        self.assertEqual(reply1.get("target_module"), "job_masters")
        sd1 = reply1["structured_draft"]
        self.assertEqual(sd1["module"], "job_masters")
        self.assertFalse(sd1["saved"])
        self.assertEqual(sd1["data"]["job_title"], "HR Manager")
        self.assertEqual(sd1["data"]["department"], "Human Resources")
        self.assertTrue(any(l.get("screen") == "jobs" for l in reply1.get("navigation_links", [])))

        # Step 7: manual location edit preserved while department updates via chat
        manual_edited_sd = dict(sd1)
        manual_edited_sd["data"] = dict(sd1["data"], location="Bengaluru (Hybrid)")
        dept_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Change the department to Administration.",
                "screen": "jobs",
                "active_draft": manual_edited_sd,
                "active_drafts": {"job_masters": manual_edited_sd},
            },
        )
        self.assertEqual(dept_res.status_code, 200)
        reply2 = dept_res.json()["reply"]
        self.assertEqual(reply2["response_type"], "draft_update")
        sd2 = reply2["structured_draft"]
        self.assertEqual(sd2["data"]["department"], "Administration")
        self.assertEqual(sd2["data"]["job_title"], "HR Manager")
        self.assertEqual(sd2["data"]["location"], "Bengaluru (Hybrid)")

        # Step 7: "Update the job description." without explicit "to ..." text
        prev_desc = sd2["data"].get("job_description", "")
        desc_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Update the job description.",
                "screen": "jobs",
                "active_draft": sd2,
                "active_drafts": {"job_masters": sd2},
            },
        )
        self.assertEqual(desc_res.status_code, 200)
        reply3 = desc_res.json()["reply"]
        self.assertEqual(reply3["response_type"], "draft_update")
        sd3 = reply3["structured_draft"]
        self.assertNotEqual(sd3["data"].get("job_description", ""), prev_desc)
        self.assertEqual(sd3["data"]["department"], "Administration")
        self.assertEqual(sd3["data"]["location"], "Bengaluru (Hybrid)")

        # Step 7: "Show me the current draft." summarizes latest draft
        show_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Show me the current draft.",
                "screen": "jobs",
                "active_draft": sd3,
                "active_drafts": {"job_masters": sd3},
            },
        )
        self.assertEqual(show_res.status_code, 200)
        reply4 = show_res.json()["reply"]
        self.assertIn("HR Manager", reply4["answer_text"])
        self.assertIn("Administration", reply4["answer_text"])

        # Ensure zero DB job masters were auto-saved
        after_jobs = len(self.client.get("/api/jobs", headers=self.hr_headers).json()["jobs"])
        self.assertEqual(after_jobs, before_jobs)

        # Role Master regression: exact permissions without leaking manage_permissions
        role_res = self.client.post(
            "/api/assistant/chat",
            headers=self.super_headers,
            json={
                "question": "Prepare a User Role Master draft for Hiring Coordinator with manage_jobs and shortlist_candidates permissions.",
                "screen": "assistant",
            },
        )
        self.assertEqual(role_res.status_code, 200)
        role_sd = role_res.json()["reply"]["structured_draft"]
        self.assertEqual(role_sd["module"], "role_master")
        self.assertEqual(role_sd["data"]["role_name"], "Hiring Coordinator")
        self.assertEqual(role_sd["data"]["permissions"], ["manage_jobs", "shortlist_candidates"])

        # Email Composer regression: explicit email address without needing DB candidate match
        em_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Prepare an email to candidate@acme.com regarding interview reschedule",
                "screen": "assistant",
            },
        )
        self.assertEqual(em_res.status_code, 200)
        em_sd = em_res.json()["reply"]["structured_draft"]
        self.assertEqual(em_sd["module"], "email_communication")
        self.assertEqual(em_sd["data"]["recipient_email"], "candidate@acme.com")

    def test_12_phase12c_ai_workflow_builder_dynamic_regen_and_context(self):
        wf_count_before = len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"])

        # 1) Exact Phase 12C 3-round Senior Frontend Developer prompt (and verify 0 DB save)
        res3 = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Create a 3-round interview workflow for Senior Frontend Developer. Include technical assessment, coding round and final managerial discussion.",
                "screen": "assistant",
            },
        )
        self.assertEqual(res3.status_code, 200)
        rep3 = res3.json()["reply"]
        self.assertEqual(rep3["response_type"], "structured_draft")
        sd3 = rep3["structured_draft"]
        self.assertEqual(sd3["module"], "workflows")
        self.assertFalse(sd3["saved"])
        self.assertEqual(sd3["data"]["status"], "inactive")
        r3 = sd3["data"]["rounds"]
        self.assertEqual(len(r3), 3)
        self.assertEqual(r3[0]["interview_type"], "Technical Interview")
        self.assertEqual(r3[1]["interview_type"], "Coding / Practical Assessment")
        self.assertEqual(r3[2]["interview_type"], "Final Management Round")
        for r in r3:
            self.assertEqual(r["decision_options"], ["Pass", "Fail", "Hold", "Needs Further Review"])

        # 2) Dynamic counts & archetypes: 2-round, 4-round, technical-only, HR & managerial, custom, voice
        for prompt_txt, expected_len, extra_check in [
            ("Create a two-round interview process for Backend Developer", 2, lambda rds: rds[0]["interview_type"] == "HR Screening"),
            ("Create a 4-round interview workflow for Full Stack Architect", 4, lambda rds: len(rds) == 4),
            ("Create a technical-only interview for Platform Engineer", 2, lambda rds: all(x["interview_type"] != "HR Screening" for x in rds)),
            ("Create an HR and managerial interview workflow for Operations Lead", 2, lambda rds: rds[0]["interview_type"] == "HR Screening" and rds[1]["interview_type"] == "Final Management Round"),
            ("Create a custom interview process for UX Lead", 3, lambda rds: any(x["interview_type"] == "Custom Round" for x in rds)),
        ]:
            dyn = self.client.post(
                "/api/assistant/chat",
                headers=self.hr_headers,
                json={"question": prompt_txt, "screen": "workflows"},
            )
            self.assertEqual(dyn.status_code, 200, prompt_txt)
            d_sd = dyn.json()["reply"]["structured_draft"]
            self.assertIsNotNone(d_sd, prompt_txt)
            self.assertEqual(len(d_sd["data"]["rounds"]), expected_len, prompt_txt)
            self.assertTrue(extra_check(d_sd["data"]["rounds"]), prompt_txt)

        # Voice transcript without punctuation
        voice_res = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "create a three round interview workflow for senior frontend developer include technical assessment coding round and final managerial discussion",
                "input_mode": "voice",
                "screen": "workflows",
            },
        )
        self.assertEqual(voice_res.status_code, 200)
        v_rep = voice_res.json()["reply"]
        self.assertEqual(v_rep["input_mode"], "voice")
        self.assertEqual(len(v_rep["structured_draft"]["data"]["rounds"]), 3)

        # 3) Chat field updates (feedback optional, scoring + passing score, invalid score rejection)
        fb_opt = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Make Round 2 written feedback optional and set passing score to 80",
                "active_draft": sd3,
                "active_drafts": {"workflows": sd3},
            },
        )
        self.assertEqual(fb_opt.status_code, 200)
        fb_sd = fb_opt.json()["reply"]["structured_draft"]
        self.assertFalse(fb_sd["data"]["rounds"][1]["written_feedback_mandatory"])
        self.assertTrue(fb_sd["data"]["rounds"][1]["scoring_enabled"])
        self.assertEqual(fb_sd["data"]["rounds"][1]["min_passing_score"], 80.0)

        bad_score = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Set Round 2 passing score to 150",
                "active_draft": fb_sd,
                "active_drafts": {"workflows": fb_sd},
            },
        )
        self.assertEqual(bad_score.json()["reply"]["response_type"], "validation_result")

        # 4) Regenerate ONLY Round 2 while keeping Round 1 manual edit intact
        edited_sd3 = dict(fb_sd)
        edited_sd3["data"] = dict(fb_sd["data"])
        edited_sd3["data"]["rounds"] = [dict(x) for x in fb_sd["data"]["rounds"]]
        edited_sd3["data"]["rounds"][0]["description"] = "CUSTOM MANUAL ROUND 1 EDIT"
        edited_sd3["data"]["rounds"][0]["localKey"] = "rk-1"
        edited_sd3["data"]["rounds"][1]["localKey"] = "rk-2"

        regen_one = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Regenerate Round 2 focusing on React state management",
                "screen": "workflows",
                "active_draft": edited_sd3,
                "active_drafts": {"workflows": edited_sd3},
            },
        )
        self.assertEqual(regen_one.status_code, 200)
        r1_sd = regen_one.json()["reply"]["structured_draft"]
        self.assertEqual(regen_one.json()["reply"]["response_type"], "draft_update")
        self.assertEqual(r1_sd["data"]["rounds"][0]["description"], "CUSTOM MANUAL ROUND 1 EDIT")
        self.assertEqual(r1_sd["data"]["rounds"][0]["localKey"], "rk-1")
        self.assertEqual(r1_sd["data"]["rounds"][1]["localKey"], "rk-2")
        self.assertIn("react state management", r1_sd["data"]["rounds"][1]["description"].lower())

        # 5) Regenerate complete workflow with 4 rounds (still 0 DB writes)
        regen_all = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Regenerate the complete workflow with 4 rounds",
                "screen": "workflows",
                "active_draft": r1_sd,
                "active_drafts": {"workflows": r1_sd},
            },
        )
        self.assertEqual(regen_all.status_code, 200)
        ra_sd = regen_all.json()["reply"]["structured_draft"]
        self.assertEqual(len(ra_sd["data"]["rounds"]), 4)
        self.assertEqual(ra_sd["draft_id"], sd3["draft_id"])

        # 6) Contextual intelligence with existing Job Master + active workflow warning + RBAC check
        jm_ctx = self.client.post(
            "/api/assistant/chat",
            headers=self.hr_headers,
            json={
                "question": "Create a 3-round workflow for this job",
                "screen": "jobs",
                "job_master_id": self.jm_id,
            },
        )
        self.assertEqual(jm_ctx.status_code, 200)
        jm_sd = jm_ctx.json()["reply"]["structured_draft"]
        self.assertEqual(jm_sd["data"]["job_master_id"], self.jm_id)

        unauth = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={"question": "Create a 3-round interview workflow for Senior Frontend Developer"},
        )
        self.assertEqual(unauth.status_code, 403)

        # Confirm NO workflow DB record was created automatically
        wf_count_after = len(self.client.get("/api/workflows", headers=self.hr_headers).json()["workflows"])
        self.assertEqual(wf_count_after, wf_count_before)

    def test_13_phase12d_conduct_interview_questions_and_feedback_transfer(self):
        jm2 = self.client.post(
            "/api/jobs",
            headers=self.hr_headers,
            json={
                "job_title": "Senior Platform Engineer",
                "department": "Core Engineering",
                "job_overview": "Build distributed Python APIs and React developer dashboards.",
                "job_description": "Optimize API latency, React rendering performance, and SQL reliability.",
                "required_skills": ["React", "Python", "FastAPI", "PostgreSQL"],
            },
        )
        self.assertEqual(jm2.status_code, 201)
        jm2_id = jm2.json()["job"]["id"]

        # Create a 2-round workflow to test Round 1 feedback -> Round 2 deduplication & Conduct Interview flow
        wf2 = self.client.post(
            "/api/workflows",
            headers=self.hr_headers,
            json={
                "name": "Phase 12D Multi-Round Loop",
                "job_master_id": jm2_id,
                "status": "active",
                "rounds": [
                    {
                        "sequence_order": 1,
                        "round_name": "P12D Initial Technical Screen",
                        "interview_type": "Technical Interview",
                        "duration_minutes": 45,
                        "description": "Assess Python async patterns and SQL tuning.",
                        "interviewer_instructions": "Probe async IO and debugging fundamentals.",
                        "min_passing_criteria": "Solid debugging clarity.",
                        "approval_required": True,
                    },
                    {
                        "sequence_order": 2,
                        "round_name": "P12D Deep Architecture Round",
                        "interview_type": "Technical Interview",
                        "duration_minutes": 60,
                        "description": "Evaluate distributed API optimization and frontend React performance.",
                        "interviewer_instructions": "Check production latency diagnostics.",
                        "min_passing_criteria": "Clear architecture trade-offs.",
                        "approval_required": True,
                    },
                ],
            },
        )
        self.assertEqual(wf2.status_code, 201)
        wf2_id = wf2.json()["workflow"]["id"]

        up2 = self.client.post(
            "/api/resumes/upload",
            headers=self.hr_headers,
            data={"job_master_id": str(jm2_id), "job_title": "Senior Platform Engineer"},
            files=[("files", ("alice_12d.pdf", _make_pdf_bytes("Alice Phase12D\nalice12d@example.com\nReact Python FastAPI PostgreSQL"), "application/pdf"))],
        )
        self.assertEqual(up2.status_code, 201)
        c12d_id = up2.json()["candidates"][0]["id"]
        c12d_jid = up2.json()["candidates"][0].get("job_id") or jm2_id
        self.assertEqual(
            self.client.post("/api/shortlists", headers=self.hr_headers, json={"candidate_id": c12d_id, "job_id": c12d_jid}).status_code,
            201,
        )
        proc_res = self.client.post(
            f"/api/candidates/{c12d_id}/interview-process",
            headers=self.hr_headers,
            json={"workflow_id": wf2_id},
        )
        self.assertEqual(proc_res.status_code, 201)
        procs = self.client.get("/api/interviews/assignments", headers=self.hr_headers).json()["processes"]
        rounds = next(p for p in procs if p["candidate_id"] == c12d_id)["rounds"]
        r1_id, r2_id = rounds[0]["id"], rounds[1]["id"]

        # Assign and schedule both rounds for Interviewer One ONLY (Interviewer Two stays unassigned)
        for rid, tm in ((r1_id, "09:00"), (r2_id, "14:00")):
            self.assertEqual(
                self.client.post(f"/api/interviews/rounds/{rid}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int1-12b"]}).status_code,
                200,
            )
            self.assertEqual(
                self.client.post(
                    f"/api/interviews/rounds/{rid}/schedule",
                    headers=self.hr_headers,
                    json={"interview_date": "2026-12-20", "start_time": tm, "duration_minutes": 45, "timezone": "UTC", "interview_mode": "Online", "meeting_location": "https://meet.google.com/p12d-test"},
                ).status_code,
                200,
            )

        # Unassigned Interviewer Two MUST be blocked from accessing Round 2 workspace, notes, and assistant context
        self.assertEqual(self.client.get(f"/api/interviews/rounds/{r2_id}", headers=self.int2_headers).status_code, 403)
        self.assertEqual(
            self.client.put(f"/api/interviews/rounds/{r2_id}/preparation-notes", headers=self.int2_headers, json={"notes": "hack"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/assistant/chat",
                headers=self.int2_headers,
                json={"question": "Generate five technical questions for this candidate", "interview_round_id": r2_id, "screen": "my-interviews"},
            ).status_code,
            403,
        )

        # Submit Round 1 feedback with an already-asked question so Round 2 shows prior feedback & deduplicates it
        already_asked_q = "Walk through a Python async debugging incident you personally resolved."
        fb1_sub = self.client.post(
            f"/api/interviews/rounds/{r1_id}/feedback/submit",
            headers=self.int1_headers,
            json={
                "overall_rating": 4,
                "technical_rating": 4,
                "communication_rating": 4,
                "problem_solving_rating": 4,
                "experience_rating": 4,
                "professionalism_rating": 5,
                "key_strengths": "Strong Python async diagnostics",
                "areas_of_improvement": "Probe frontend React rendering tradeoffs next round",
                "concerns_risks": "None so far",
                "questions_asked": f"1. {already_asked_q}",
                "candidate_responses": "Explained asyncio event loop starvation.",
                "decision": "Pass",
            },
        )
        self.assertEqual(fb1_sub.status_code, 200)

        # Round 2 detail includes authorized previous_round_feedback and previous_round_questions
        r2_detail = self.client.get(f"/api/interviews/rounds/{r2_id}", headers=self.int1_headers)
        self.assertEqual(r2_detail.status_code, 200)
        rd2 = r2_detail.json()["round"]
        self.assertEqual(len(rd2["previous_round_feedback"]), 1)
        self.assertIn("Python async diagnostics", rd2["previous_round_feedback"][0]["key_strengths"])
        self.assertIn(already_asked_q, rd2["previous_round_questions"])

        # 1) Generate 5 technical questions considering candidate + JD + prior round (deduped!)
        q_gen = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Generate five technical questions for this candidate",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
            },
        )
        self.assertEqual(q_gen.status_code, 200)
        q_rep = q_gen.json()["reply"]
        self.assertEqual(q_rep["response_type"], "structured_draft")
        sd_cond = q_rep["structured_draft"]
        self.assertEqual(sd_cond["module"], "conduct_interview")
        self.assertFalse(sd_cond["saved"])
        self.assertEqual(len(sd_cond["data"]["question_items"]), 5)
        self.assertNotIn(already_asked_q, sd_cond["data"]["questions"])
        for qi in sd_cond["data"]["question_items"]:
            self.assertEqual(qi["candidate_answer"], "")

        # 2) Append topic-specific questions without wiping existing list ("Ask more questions about React performance")
        q_react = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Ask more questions about React performance",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
                "active_draft": sd_cond,
                "active_drafts": {"conduct_interview": sd_cond},
            },
        )
        self.assertEqual(q_react.status_code, 200)
        react_rep = q_react.json()["reply"]
        self.assertEqual(react_rep["response_type"], "draft_update")
        sd_cond2 = react_rep["structured_draft"]
        self.assertGreater(len(sd_cond2["data"]["question_items"]), 5)
        self.assertTrue(any("react performance" in q.lower() for q in sd_cond2["data"]["questions"]))

        # 3) Practical scenario about API optimization
        q_api = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Give me a practical scenario about API optimization",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
                "active_draft": sd_cond2,
                "active_drafts": {"conduct_interview": sd_cond2},
            },
        )
        self.assertEqual(q_api.status_code, 200)
        sd_cond3 = q_api.json()["reply"]["structured_draft"]
        self.assertTrue(any("api optimization" in it["question"].lower() and it["category"] == "Scenario-Based" for it in sd_cond3["data"]["question_items"]))

        # 4) Simplify question 2 without overwriting question 1
        orig_q1 = sd_cond3["data"]["question_items"][0]["question"]
        orig_q2 = sd_cond3["data"]["question_items"][1]["question"]
        q_simp = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Simplify question 2",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
                "active_draft": sd_cond3,
                "active_drafts": {"conduct_interview": sd_cond3},
            },
        )
        self.assertEqual(q_simp.status_code, 200)
        self.assertEqual(q_simp.json()["reply"]["response_type"], "draft_update")
        sd_cond4 = q_simp.json()["reply"]["structured_draft"]
        self.assertEqual(sd_cond4["data"]["question_items"][0]["question"], orig_q1)
        self.assertNotEqual(sd_cond4["data"]["question_items"][1]["question"], orig_q2)

        # 5) Follow-up on candidate's previous answer BEFORE any answer exists -> refuses to invent response
        no_ans_fu = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Generate follow-up questions based on the candidate's previous answer",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
                "active_draft": sd_cond4,
                "active_drafts": {"conduct_interview": sd_cond4},
            },
        )
        self.assertEqual(no_ans_fu.status_code, 200)
        self.assertEqual(no_ans_fu.json()["reply"]["response_type"], "follow_up_question")
        self.assertTrue(no_ans_fu.json()["reply"]["needs_clarification"])

        # 6) Record candidate answer via Voice input mode (editable transcript), then ask follow-up & strong answer guide
        rec_ans = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Candidate answer: We eliminated unnecessary re-renders with React.memo and added Redis query caching.",
                "input_mode": "voice",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
                "active_draft": sd_cond4,
                "active_drafts": {"conduct_interview": sd_cond4},
            },
        )
        self.assertEqual(rec_ans.status_code, 200)
        self.assertEqual(rec_ans.json()["reply"]["input_mode"], "voice")
        sd_cond5 = rec_ans.json()["reply"]["structured_draft"]
        self.assertIn("Redis query caching", sd_cond5["data"]["conduct_notes"]["candidate_answers"])

        has_ans_fu = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Generate follow-up questions based on the candidate's previous answer",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
                "active_draft": sd_cond5,
                "active_drafts": {"conduct_interview": sd_cond5},
            },
        )
        self.assertEqual(has_ans_fu.status_code, 200)
        sd_cond6 = has_ans_fu.json()["reply"]["structured_draft"]
        self.assertTrue(any(it["category"] == "Follow-Up" for it in sd_cond6["data"]["question_items"]))

        strong_g = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Explain what a strong answer should demonstrate for question 1",
                "interview_round_id": r2_id,
                "screen": "my-interviews",
                "active_draft": sd_cond6,
                "active_drafts": {"conduct_interview": sd_cond6},
            },
        )
        self.assertEqual(strong_g.status_code, 200)
        sd_cond7 = strong_g.json()["reply"]["structured_draft"]
        self.assertTrue(bool(sd_cond7["data"]["question_items"][0]["strong_answer_guide"].strip()))
        self.assertEqual(sd_cond7["data"]["question_items"][0]["candidate_answer"], "")

        # 7) Save structured conduct notes manually -> persisted privately, feedback STILL not auto-submitted
        save_prep = self.client.put(
            f"/api/interviews/rounds/{r2_id}/preparation-notes",
            headers=self.int1_headers,
            json={
                "notes": sd_cond7["data"]["notes"],
                "conduct_data": {
                    "questions": sd_cond7["data"]["question_items"],
                    "conduct_notes": sd_cond7["data"]["conduct_notes"],
                },
            },
        )
        self.assertEqual(save_prep.status_code, 200)
        r2_after = self.client.get(f"/api/interviews/rounds/{r2_id}", headers=self.int1_headers).json()["round"]
        self.assertEqual(len(r2_after["my_conduct_data"]["questions"]), len(sd_cond7["data"]["question_items"]))
        self.assertIn("Redis query caching", r2_after["my_conduct_data"]["conduct_notes"]["candidate_answers"])

        fb_ctx = self.client.get(f"/api/interviews/rounds/{r2_id}/feedback", headers=self.int1_headers).json()
        self.assertIsNone(fb_ctx["my_feedback"])

        logs = self.client.get("/api/audit-logs", headers=self.super_headers).json()["logs"]
        self.assertTrue(any(l.get("action") == "conduct_interview_notes_saved" for l in logs))

        # 8) Verify Gemini structured call path passes prior-round avoid-list + candidate context
        captured_prompts = []

        def _fake_gemini_call(provider, model, prompt, schema_cls, tool_name, system_prompt=""):
            captured_prompts.append((tool_name, prompt))
            if tool_name == "generate_contextual_interview_questions":
                return (
                    ha_module.InterviewQuestionsSetLLM(
                        questions=[
                            ha_module.InterviewQuestionItemLLM(
                                question="Gemini Q: How would you reduce FastAPI DB pool contention under burst traffic?",
                                category="Technical Knowledge",
                                strong_answer_guide="Discusses connection pool sizing, async sessions, and backpressure.",
                            )
                        ]
                    ),
                    "gemini-fake",
                )
            raise RuntimeError("Simulate fallback")

        with patch.object(ai_module, "resolve_provider", return_value="gemini"), patch.object(
            ai_module, "_structured_call", side_effect=_fake_gemini_call
        ):
            gem_q = self.client.post(
                "/api/assistant/chat",
                headers=self.int1_headers,
                json={
                    "question": "Generate 1 technical question for this candidate",
                    "interview_round_id": r2_id,
                    "screen": "my-interviews",
                },
            )
            self.assertEqual(gem_q.status_code, 200)
            self.assertIn("FastAPI DB pool contention", gem_q.json()["reply"]["structured_draft"]["data"]["questions"][0])
            gen_prompts = [p for tn, p in captured_prompts if tn == "generate_contextual_interview_questions"]
            self.assertTrue(len(gen_prompts) >= 1)
            self.assertIn(already_asked_q, gen_prompts[0])

    def test_14_phase12e_conversational_and_voice_interview_feedback(self):
        jm_e = self.client.post(
            "/api/jobs",
            headers=self.hr_headers,
            json={
                "job_title": "Staff React Engineer",
                "department": "Frontend Platform",
                "job_description": "Build resilient React design systems and performance tooling.",
                "required_skills": ["React", "TypeScript", "Web Performance"],
            },
        ).json()["job"]["id"]
        wf_e = self.client.post(
            "/api/workflows",
            headers=self.hr_headers,
            json={
                "name": "Phase 12E Feedback Loop",
                "job_master_id": jm_e,
                "status": "active",
                "rounds": [
                    {
                        "sequence_order": 1,
                        "round_name": "Frontend Deep Dive",
                        "interview_type": "Technical Interview",
                        "duration_minutes": 60,
                        "scoring_enabled": True,
                        "min_passing_score": 60,
                        "written_feedback_mandatory": True,
                        "decision_mandatory": True,
                        "approval_required": True,
                    },
                    {
                        "sequence_order": 2,
                        "round_name": "System Architecture Round",
                        "interview_type": "Technical Interview",
                        "duration_minutes": 45,
                        "scoring_enabled": True,
                        "min_passing_score": 60,
                        "written_feedback_mandatory": True,
                        "decision_mandatory": True,
                        "approval_required": True,
                    },
                ],
            },
        ).json()["workflow"]["id"]

        up_e = self.client.post(
            "/api/resumes/upload",
            headers=self.hr_headers,
            data={"job_master_id": str(jm_e), "job_title": "Staff React Engineer"},
            files=[("files", ("nina_12e.pdf", _make_pdf_bytes("Nina Phase12E\nnina12e@example.com\n6 years React TypeScript"), "application/pdf"))],
        )
        self.assertEqual(up_e.status_code, 201)
        cand_e_id = up_e.json()["candidates"][0]["id"]
        cand_e_jid = up_e.json()["candidates"][0].get("job_id") or jm_e
        self.assertEqual(
            self.client.post("/api/shortlists", headers=self.hr_headers, json={"candidate_id": cand_e_id, "job_id": cand_e_jid}).status_code,
            201,
        )
        self.assertEqual(
            self.client.post(f"/api/candidates/{cand_e_id}/interview-process", headers=self.hr_headers, json={"workflow_id": wf_e}).status_code,
            201,
        )
        procs = self.client.get("/api/interviews/assignments", headers=self.hr_headers).json()["processes"]
        e_rounds = next(p for p in procs if p["candidate_id"] == cand_e_id)["rounds"]
        r_e_id = e_rounds[0]["id"]
        r_e2_id = e_rounds[1]["id"]

        self.assertEqual(
            self.client.post(f"/api/interviews/rounds/{r_e_id}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int1-12b"]}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{r_e_id}/schedule",
                headers=self.hr_headers,
                json={"interview_date": "2026-12-21", "start_time": "10:00", "duration_minutes": 60, "timezone": "UTC", "interview_mode": "Online", "meeting_location": "https://meet.google.com/p12e"},
            ).status_code,
            200,
        )

        # Save Phase 12D conduct questions & human answer first so contextual carry-over can reuse them cleanly
        self.assertEqual(
            self.client.put(
                f"/api/interviews/rounds/{r_e_id}/preparation-notes",
                headers=self.int1_headers,
                json={
                    "notes": "Conduct Qs",
                    "conduct_data": {
                        "questions": [
                            {"id": "q1", "question": "Explain React reconciliation trade-offs.", "category": "Technical Knowledge", "asked": True, "candidate_answer": "Explained fiber scheduling clearly."}
                        ],
                        "conduct_notes": {"candidate_answers": ""},
                    },
                },
            ).status_code,
            200,
        )

        # Unauthorized / unassigned interviewer MUST be blocked (403)
        unauth_fb = self.client.post(
            "/api/assistant/chat",
            headers=self.int2_headers,
            json={
                "question": "The candidate has strong React knowledge. Overall, I recommend Pass.",
                "interview_round_id": r_e_id,
                "screen": "my-interviews",
            },
        )
        self.assertEqual(unauth_fb.status_code, 403)

        # 1) Natural conversational feedback extraction via chat (no explicit word "feedback" required!)
        chat1 = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "The candidate has strong React knowledge, good component design skills, but needs improvement in performance optimization. Communication was good. Overall, I recommend Pass.",
                "interview_round_id": r_e_id,
                "screen": "my-interviews",
            },
        )
        self.assertEqual(chat1.status_code, 200)
        rep1 = chat1.json()["reply"]
        self.assertEqual(rep1["response_type"], "structured_draft")
        sd1 = rep1["structured_draft"]
        self.assertEqual(sd1["module"], "interview_feedback")
        self.assertFalse(sd1["saved"])
        d1 = sd1["data"]
        self.assertIn("React knowledge", d1["key_strengths"])
        self.assertIn("performance optimization", d1["areas_of_improvement"])
        self.assertIn("Communication was good", d1["communication_observations"])
        self.assertEqual(d1["decision"], "Pass")
        # Never invents numeric ratings or fabricates answers!
        self.assertIsNone(d1["overall_rating"])
        self.assertIsNone(d1["technical_rating"])
        self.assertIsNone(d1["problem_solving_rating"])
        # Reuses verified Phase 12D conduct questions & human answer!
        self.assertIn("React reconciliation trade-offs", d1["questions_asked"])
        self.assertIn("Explained fiber scheduling clearly", d1["candidate_responses"])
        # Intelligent missing-mandatory & follow-ups
        meta1 = d1["assistant_meta"]
        self.assertTrue(len(meta1["missing_mandatory_fields"]) >= 1)
        self.assertTrue(len(meta1["follow_up_questions"]) >= 1)

        # Confirm NO interview_feedback DB record was created automatically yet!
        fb_check0 = self.client.get(f"/api/interviews/rounds/{r_e_id}/feedback", headers=self.int1_headers).json()
        self.assertIsNone(fb_check0["my_feedback"])

        # 2) Out-of-range rating validation returns helpful follow-up without corrupting draft
        bad_rate = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Change the communication rating to 9",
                "interview_round_id": r_e_id,
                "screen": "my-interviews",
                "active_draft": sd1,
                "active_drafts": {"interview_feedback": sd1},
            },
        )
        self.assertEqual(bad_rate.status_code, 200)
        self.assertEqual(bad_rate.json()["reply"]["response_type"], "follow_up_question")

        # 3) Mixed manual edit + second voice message: only requested fields change, manual edits stay intact!
        manual_edited_sd1 = dict(sd1)
        manual_edited_sd1["data"] = dict(d1, technical_rating=5, concerns_risks="Check notice period availability.")

        voice_upd = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Change the communication rating to 4 and add that the candidate explained technical concepts clearly.",
                "input_mode": "voice",
                "interview_round_id": r_e_id,
                "screen": "my-interviews",
                "active_draft": manual_edited_sd1,
                "active_drafts": {"interview_feedback": manual_edited_sd1},
            },
        )
        self.assertEqual(voice_upd.status_code, 200)
        rep_v = voice_upd.json()["reply"]
        self.assertEqual(rep_v["input_mode"], "voice")
        self.assertEqual(rep_v["response_type"], "draft_update")
        sd2 = rep_v["structured_draft"]
        d2 = sd2["data"]
        self.assertEqual(d2["communication_rating"], 4)
        self.assertIn("explained technical concepts clearly", (d2["technical_observations"] + d2["communication_observations"]).lower())
        # Preserved unrelated manual edits & prior observations!
        self.assertEqual(d2["technical_rating"], 5)
        self.assertEqual(d2["concerns_risks"], "Check notice period availability.")
        self.assertIn("React knowledge", d2["key_strengths"])
        self.assertEqual(d2["decision"], "Pass")

        # 4) Manual Save Draft -> Manual Final Submit -> Locked Duplicate Prevention (409) & Assistant lock guard
        save_draft = self.client.put(
            f"/api/interviews/rounds/{r_e_id}/feedback/draft",
            headers=self.int1_headers,
            json={**d2, "overall_rating": 4},
        )
        self.assertEqual(save_draft.status_code, 200)
        self.assertEqual(save_draft.json()["my_feedback"]["status"], "Draft")

        sub_final = self.client.post(
            f"/api/interviews/rounds/{r_e_id}/feedback/submit",
            headers=self.int1_headers,
            json={**d2, "overall_rating": 4},
        )
        self.assertEqual(sub_final.status_code, 200)
        self.assertEqual(sub_final.json()["my_feedback"]["status"], "Submitted")
        self.assertTrue(len(sub_final.json()["my_feedback"]["revisions"]) >= 2)

        dup_sub = self.client.post(
            f"/api/interviews/rounds/{r_e_id}/feedback/submit",
            headers=self.int1_headers,
            json={**d2, "overall_rating": 4},
        )
        self.assertEqual(dup_sub.status_code, 409)

        locked_chat = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Change the communication rating to 2",
                "interview_round_id": r_e_id,
                "screen": "my-interviews",
                "active_draft": sd2,
                "active_drafts": {"interview_feedback": sd2},
            },
        )
        self.assertEqual(locked_chat.status_code, 200)
        self.assertEqual(locked_chat.json()["reply"]["response_type"], "validation_result")
        self.assertFalse(locked_chat.json()["reply"]["validation_result"]["valid"])

        logs = self.client.get("/api/audit-logs", headers=self.super_headers).json()["logs"]
        self.assertTrue(any(l.get("action") == "assistant_feedback_draft_prepared" for l in logs))
        self.assertTrue(any(l.get("action") == "assistant_feedback_draft_updated" for l in logs))

        # 5) Verify Gemini LLM structured feedback extraction path cleanly
        with patch.object(ai_module, "resolve_provider", return_value="gemini"), patch.object(
            ai_module,
            "_structured_call",
            return_value=(
                ha_module.InterviewFeedbackExtractionLLM(
                    communication_rating=5,
                    communication_observations="Articulate technical storytelling.",
                    ai_summary_note="Summarized from interviewer Gemini test.",
                    follow_up_questions=["Would you like to add a problem-solving rating?"],
                ),
                "gemini-fake",
            ),
        ):
            # Unsubmitted assigned round check (r_e2_id) for Nina Phase12E
            self.assertEqual(
                self.client.post(f"/api/interviews/rounds/{r_e2_id}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int1-12b"]}).status_code,
                200,
            )
            gem_fb = self.client.post(
                "/api/assistant/chat",
                headers=self.int1_headers,
                json={
                    "question": "Prepare structured feedback for Nina Phase12E",
                    "interview_round_id": r_e2_id,
                    "screen": "my-interviews",
                },
            )
            self.assertEqual(gem_fb.status_code, 200)
            g_data = gem_fb.json()["reply"]["structured_draft"]["data"]
            self.assertEqual(g_data["communication_rating"], 5)
            self.assertIn("Articulate technical storytelling", g_data["communication_observations"])

        # 6) Critical UX Correction: blank assistant prep (no observations stated) never injects screening placeholder text into form fields,
        #    and manual fields already seeded from the modal are preserved when asking the assistant to prepare feedback.
        blank_prep = self.client.post(
            "/api/assistant/chat",
            headers=self.int1_headers,
            json={
                "question": "Prepare feedback for Nina Phase12E",
                "interview_round_id": r_e2_id,
                "screen": "my-interviews",
                "active_drafts": {
                    "interview_feedback": {
                        "draft_id": f"draft-interview_feedback-local-manual-{r_e2_id}",
                        "module": "interview_feedback",
                        "source": "manual_seed",
                        "data": {
                            "round_id": r_e2_id,
                            "candidate_id": cand_e_id,
                            "candidate_name": "Nina Phase12E",
                            "overall_rating": None,
                            "technical_rating": 4,
                            "concerns_risks": "Manual note before assistant.",
                            "key_strengths": "",
                            "areas_of_improvement": "",
                            "decision": "",
                        },
                    }
                },
            },
        )
        self.assertEqual(blank_prep.status_code, 200)
        bp_data = blank_prep.json()["reply"]["structured_draft"]["data"]
        self.assertEqual(bp_data["key_strengths"], "")
        self.assertEqual(bp_data["areas_of_improvement"], "")
        self.assertIsNone(bp_data["overall_rating"])
        self.assertEqual(bp_data["technical_rating"], 4)
        self.assertEqual(bp_data["concerns_risks"], "Manual note before assistant.")
        self.assertEqual(bp_data["decision"], "")

    def test_15_phase12f_consolidated_short_long_feedback_and_assistant_qa(self):
        """Phase 12F: Short/Long consolidated views, cross-round comparison, final decision fields, RBAC & Assistant Q&A."""
        jm = self.client.post(
            "/api/jobs",
            headers=self.hr_headers,
            json={
                "job_title": "Staff Platform Architect",
                "department": "Architecture",
                "job_description": "Lead scalable cloud systems and cross-team technical mentorship.",
                "required_skills": ["Python", "Distributed Systems"],
            },
        )
        self.assertEqual(jm.status_code, 201)
        jm_f = jm.json()["job"]["id"]

        wf_f = self.client.post(
            "/api/workflows",
            headers=self.hr_headers,
            json={
                "name": "Architecture 2-Round Loop",
                "job_master_id": jm_f,
                "status": "active",
                "rounds": [
                    {
                        "sequence_order": 1,
                        "round_name": "Core Technical Round",
                        "interview_type": "Technical Interview",
                        "duration_minutes": 45,
                        "approval_required": False,
                    },
                    {
                        "sequence_order": 2,
                        "round_name": "Executive Architecture Round",
                        "interview_type": "Final Management Round",
                        "duration_minutes": 60,
                        "allow_multiple_interviewers": True,
                        "approval_required": False,
                    },
                ],
            },
        )
        self.assertEqual(wf_f.status_code, 201)
        wf_f_id = wf_f.json()["workflow"]["id"]

        up_f = self.client.post(
            "/api/resumes/upload",
            headers=self.hr_headers,
            data={"job_master_id": str(jm_f), "job_title": "Staff Platform Architect"},
            files=[("files", ("maya_12f.pdf", _make_pdf_bytes("Maya Phase12F\nmaya12f@example.com\n10 years Python Distributed Systems"), "application/pdf"))],
        )
        self.assertEqual(up_f.status_code, 201)
        cand_f_id = up_f.json()["candidates"][0]["id"]
        cand_f_name = up_f.json()["candidates"][0]["name"]
        cand_f_jid = up_f.json()["candidates"][0].get("job_id") or jm_f
        self.assertEqual(
            self.client.post("/api/shortlists", headers=self.hr_headers, json={"candidate_id": cand_f_id, "job_id": cand_f_jid}).status_code,
            201,
        )
        self.assertEqual(
            self.client.post(f"/api/candidates/{cand_f_id}/interview-process", headers=self.hr_headers, json={"workflow_id": wf_f_id}).status_code,
            201,
        )
        procs = self.client.get("/api/interviews/assignments", headers=self.hr_headers).json()["processes"]
        rounds_f = next(p for p in procs if p["candidate_id"] == cand_f_id)["rounds"]
        r1_id, r2_id = rounds_f[0]["id"], rounds_f[1]["id"]

        self.assertEqual(
            self.client.post(f"/api/interviews/rounds/{r1_id}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int1-12b"]}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(f"/api/interviews/rounds/{r2_id}/assign", headers=self.hr_headers, json={"interviewer_user_ids": ["sub-int1-12b", "sub-int2-12b"]}).status_code,
            200,
        )
        for rid, tm in ((r1_id, "09:00"), (r2_id, "14:00")):
            self.assertEqual(
                self.client.post(
                    f"/api/interviews/rounds/{rid}/schedule",
                    headers=self.hr_headers,
                    json={"interview_date": "2026-12-22", "start_time": tm, "duration_minutes": 45, "timezone": "UTC", "interview_mode": "Online", "meeting_location": "https://meet.google.com/p12f"},
                ).status_code,
                200,
            )
            self.assertEqual(
                self.client.patch(f"/api/interviews/rounds/{rid}/lifecycle", headers=self.hr_headers, json={"status": "Completed"}).status_code,
                200,
            )

        # Round 1 feedback (Pass, 4/5) + Round 2 panel feedback (int1 Pass 5/5 vs int2 Hold 3/5 -> conflict & trajectory)
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{r1_id}/feedback/submit",
                headers=self.int1_headers,
                json={
                    "overall_rating": 4,
                    "technical_rating": 4,
                    "communication_rating": 4,
                    "problem_solving_rating": 4,
                    "key_strengths": "Strong API modeling.",
                    "areas_of_improvement": "Add deeper caching metrics.",
                    "technical_observations": "Clean idempotency design.",
                    "questions_asked": "Explain API pagination.",
                    "candidate_responses": "Described cursor-based pagination.",
                    "decision": "Pass",
                    "recommended_next_steps": "Proceed to Next Round",
                },
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{r2_id}/feedback/submit",
                headers=self.int1_headers,
                json={
                    "overall_rating": 5,
                    "technical_rating": 5,
                    "communication_rating": 5,
                    "problem_solving_rating": 5,
                    "key_strengths": "Strong API modeling.",
                    "areas_of_improvement": "Add deeper caching metrics.",
                    "technical_observations": "Deep failover architecture walkthrough.",
                    "decision": "Pass",
                    "recommended_next_steps": "Proceed to Next Round",
                },
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/api/interviews/rounds/{r2_id}/feedback/submit",
                headers=self.int2_headers,
                json={
                    "overall_rating": 3,
                    "technical_rating": 3,
                    "communication_rating": 4,
                    "problem_solving_rating": 3,
                    "key_strengths": "Clear executive presence.",
                    "concerns_risks": "Scale testing needed for 10x traffic.",
                    "decision": "Hold",
                    "recommended_next_steps": "Keep on Hold",
                },
            ).status_code,
            200,
        )

        # 1) Consolidated endpoint returns complete Overview, Short View, Long View & Comparison without mutating DB
        cf_res = self.client.get(f"/api/candidates/{cand_f_id}/consolidated-feedback", headers=self.hr_headers)
        self.assertEqual(cf_res.status_code, 200)
        cf = cf_res.json()["consolidated_feedback"]
        self.assertEqual(cf["overview"]["candidate_name"], cand_f_name)
        self.assertIn("Architecture 2-Round Loop", cf["overview"]["workflow_name"])
        self.assertEqual(cf["overview"]["completed_interview_rounds"], 2)
        self.assertEqual(cf["overview"]["total_submitted_feedback"], 3)
        self.assertIn("Assistant-Generated Summary", cf["short_view"]["assistant_summary_label"])
        self.assertEqual(cf["short_view"]["technical_assessment"]["average_rating"], 4.0)
        self.assertEqual(len(cf["short_view"]["round_wise_decisions"]), 2)
        self.assertEqual(len(cf["long_view"]["rounds"]), 2)
        self.assertEqual(cf["long_view"]["rounds"][0]["submissions"][0]["questions_asked"], "Explain API pagination.")
        self.assertEqual(cf["long_view"]["rounds"][0]["submissions"][0]["candidate_responses"], "Described cursor-based pagination.")
        self.assertTrue(len(cf["comparison"]["consistent_strengths"]) >= 1)
        self.assertEqual(cf["comparison"]["repeated_skill_gaps"][0]["count"], 2)
        self.assertTrue(len(cf["comparison"]["conflicting_observations"]) >= 1)

        # 2) RBAC enforcement: unassigned user blocked 403; assigned interviewer int2 ONLY sees Round 2 own feedback & restricted approval comments
        self.assertEqual(
            self.client.get(f"/api/candidates/{cand_f_id}/consolidated-feedback", headers=self.job_only_headers).status_code,
            403,
        )
        cf_int2 = self.client.get(f"/api/candidates/{cand_f_id}/consolidated-feedback", headers=self.int2_headers)
        self.assertEqual(cf_int2.status_code, 200)
        cf_int2_data = cf_int2.json()["consolidated_feedback"]
        self.assertEqual(len(cf_int2_data["long_view"]["rounds"]), 1)
        self.assertEqual(len(cf_int2_data["long_view"]["rounds"][0]["submissions"]), 1)
        self.assertTrue(cf_int2_data["long_view"]["rounds"][0]["approver_comments_restricted"])
        self.assertEqual(cf_int2_data["comparison"]["conflicting_observations"], [])

        # 3) All 6 Hiring Workflow Assistant Phase 12F Q&A prompts + interviewer 403 scoping
        for q_txt, expected_substr in (
            (f"Summarize {cand_f_name}'s interview performance.", "Technical avg"),
            (f"What are {cand_f_name}'s strongest areas?", "Strong API modeling"),
            (f"What skill gaps were identified for {cand_f_name}?", "Add deeper caching metrics"),
            (f"Compare feedback from all interview rounds for {cand_f_name}.", "Round 1"),
            (f"Are there any conflicting recommendations for {cand_f_name}?", "Pass"),
            (f"What areas should management review before making a decision for {cand_f_name}?", "Scale testing needed"),
        ):
            qa = self.client.post(
                "/api/assistant/chat",
                headers=self.hr_headers,
                json={"question": q_txt, "candidate_id": cand_f_id, "screen": "final-review"},
            )
            self.assertEqual(qa.status_code, 200, q_txt)
            self.assertIn(expected_substr, qa.json()["reply"]["answer_text"], q_txt)

        # Interviewer cannot inspect cross-panel conflicts or org management review via Assistant
        self.assertEqual(
            self.client.post(
                "/api/assistant/chat",
                headers=self.int2_headers,
                json={"question": "Are there any conflicting recommendations?", "candidate_id": cand_f_id},
            ).status_code,
            403,
        )

        # 4) Final Hiring Review bundle embeds consolidated_feedback & manual decision stores management_comments + additional_notes
        fr_det = self.client.get(f"/api/final-review/{cand_f_id}", headers=self.hr_headers)
        self.assertEqual(fr_det.status_code, 200)
        self.assertIn("consolidated_feedback", fr_det.json()["detail"])

        dec_res = self.client.post(
            f"/api/final-review/{cand_f_id}/decision",
            headers=self.hr_headers,
            json={
                "decision_type": "Select / Hire",
                "comment": "Strong architecture consensus after calibration.",
                "reason": "Exceeds technical bar.",
                "management_comments": "Executive sponsor approved compensation band.",
                "additional_notes": "Pair with principal SRE during onboarding.",
            },
        )
        self.assertEqual(dec_res.status_code, 200)
        saved_fr = dec_res.json()["detail"]["final_review"]
        self.assertEqual(saved_fr["status"], "Selected")
        self.assertEqual(saved_fr["management_review_comments"], "Executive sponsor approved compensation band.")
        self.assertIn("Pair with principal SRE", saved_fr["additional_considerations"])


if __name__ == "__main__":
    unittest.main()
