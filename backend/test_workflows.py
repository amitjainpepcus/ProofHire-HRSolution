"""
test_workflows.py - Comprehensive Part 3 Interview Workflow Builder tests for ProofHire.

Covers all Part 3 scenarios:
  - Create 2-round, 3-round, and 4-round workflows + Custom Round
  - Qualitative rounds (no forced score) and numeric scoring validation
  - Reorder rounds and save (immutable versioning)
  - Workflow preview before saving/activating
  - Edit & duplicate workflows
  - Activate, deactivate, and prevent conflicting active workflows per job (409)
  - Explicit replacement of active workflow for a job
  - Assign workflows to Job Master records and inspect via GET /api/jobs/{id}/workflow
  - Initialize interview process for a shortlisted candidate (and prevent duplicates 409)
  - Edit/replace workflow and verify existing candidate retains original workflow version while new candidate uses latest active version
  - RBAC: Admin/HR & Super Admin full access; Interviewer restricted (403 on management, scoped read on assigned candidate only); 401 unauth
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
            boundary = "----ProofHireWorkflowBoundary7MA4"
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
    public_jwk["kid"] = "workflow-test-kid"
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, {"keys": [public_jwk]}


def _round(
    name: str,
    interview_type: str = "Technical Interview",
    duration: int = 45,
    is_mandatory: bool = True,
    approval_required: bool = True,
    allow_multiple: bool = False,
    scoring_enabled: bool = False,
    min_passing_score: Optional[float] = None,
    criteria: str = "",
    instructions: str = "",
) -> Dict[str, Any]:
    return {
        "round_name": name,
        "interview_type": interview_type,
        "description": f"{name} evaluation step",
        "duration_minutes": duration,
        "is_mandatory": is_mandatory,
        "approval_required": approval_required,
        "allow_multiple_interviewers": allow_multiple,
        "scoring_enabled": scoring_enabled,
        "min_passing_score": min_passing_score,
        "min_passing_criteria": criteria,
        "written_feedback_mandatory": True,
        "decision_mandatory": True,
        "decision_options": ["Pass", "Fail", "Hold", "Needs Further Review"],
        "interviewer_instructions": instructions,
    }


class TestInterviewWorkflowBuilder(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "workflow_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://workflow-mock.supabase.co"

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
            cls.int_headers = {"Authorization": f"Bearer {cls._make_token('sub-int', 'int@proofhire.test', 'Tech Interviewer')}"}

            assert cls.client.get("/api/auth/me", headers=cls.super_headers).status_code == 200
            assert cls.client.post(
                "/api/users",
                headers=cls.super_headers,
                json={"email": "hr@proofhire.test", "full_name": "HR Admin", "role": "admin", "is_active": True},
            ).status_code == 201
            assert cls.client.post(
                "/api/users",
                headers=cls.super_headers,
                json={"email": "int@proofhire.test", "full_name": "Tech Interviewer", "role": "interviewer", "is_active": True},
            ).status_code == 201
            assert cls.client.get("/api/auth/me", headers=cls.admin_headers).json()["user"]["role"] == "admin"
            assert cls.client.get("/api/auth/me", headers=cls.int_headers).json()["user"]["role"] == "interviewer"

            # Create 3 Job Masters
            jm1 = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={"job_title": "Accountant", "required_skills": ["Accounting", "Excel"]},
            )
            cls.jm_acct = jm1.json()["job"]["id"]

            jm2 = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={"job_title": "Frontend Developer", "required_skills": ["React", "TypeScript"]},
            )
            cls.jm_fe = jm2.json()["job"]["id"]

            jm3 = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={"job_title": "Senior Engineer", "required_skills": ["Architecture", "Python"]},
            )
            cls.jm_se = jm3.json()["job"]["id"]

            # Upload 2 candidates under Frontend Developer & 1 under Accountant
            up_fe = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Frontend Developer",
                    "job_description": "React and TypeScript frontend applications.",
                    "job_master_id": str(cls.jm_fe),
                },
                files=[
                    ("files", ("fe1.pdf", cls._make_pdf("Elena FE\nelena@example.com\n5 years React, TypeScript"), "application/pdf")),
                    ("files", ("fe2.pdf", cls._make_pdf("Marcus FE\nmarcus@example.com\n4 years React, JavaScript"), "application/pdf")),
                ],
            )
            assert up_fe.status_code == 201, up_fe.content
            cls.fe_job_id = up_fe.json()["job"]["id"]
            cls.cand_fe1 = up_fe.json()["candidates"][0]["id"]
            cls.cand_fe2 = up_fe.json()["candidates"][1]["id"]

            up_acct = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Accountant",
                    "job_description": "Financial reporting and auditing.",
                    "job_master_id": str(cls.jm_acct),
                },
                files=[
                    ("files", ("acct1.pdf", cls._make_pdf("Nadia CPA\nnadia@example.com\nCPA Accountant"), "application/pdf")),
                ],
            )
            assert up_acct.status_code == 201, up_acct.content
            cls.acct_job_id = up_acct.json()["job"]["id"]
            cls.cand_acct1 = up_acct.json()["candidates"][0]["id"]

            # Shortlist cand_fe1 and cand_fe2; leave cand_acct1 un-shortlisted initially
            sl1 = cls.client.post(
                "/api/shortlists",
                headers=cls.admin_headers,
                json={"candidate_id": cls.cand_fe1, "job_id": cls.fe_job_id, "status": "Shortlisted", "notes": "Great FE match"},
            )
            assert sl1.status_code == 201
            cls.sl_fe1 = sl1.json()["shortlist"]["id"]

            sl2 = cls.client.post(
                "/api/shortlists",
                headers=cls.admin_headers,
                json={"candidate_id": cls.cand_fe2, "job_id": cls.fe_job_id, "status": "Shortlisted", "notes": "Solid portfolio"},
            )
            assert sl2.status_code == 201
            cls.sl_fe2 = sl2.json()["shortlist"]["id"]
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
        return jwt.encode(payload, cls.private_key, algorithm="RS256", headers={"kid": "workflow-test-kid"})

    @classmethod
    def _make_pdf(cls, text: str) -> bytes:
        doc = fitz.open()
        page = doc.new_page()
        page.insert_textbox(fitz.Rect(50, 50, 550, 750), text, fontsize=11)
        data = doc.tobytes()
        doc.close()
        return data

    def test_01_rbac_and_metadata(self):
        # Unauth -> 401
        self.assertEqual(self.client.get("/api/workflows").status_code, 401)
        self.assertEqual(self.client.get("/api/workflows/metadata").status_code, 401)

        # Interviewer -> 403 on all workflow management & initiation routes
        self.assertEqual(self.client.get("/api/workflows", headers=self.int_headers).status_code, 403)
        self.assertEqual(
            self.client.post(
                "/api/workflows",
                headers=self.int_headers,
                json={"name": "Rogue", "rounds": [_round("Screen", "HR Screening")]},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                f"/api/candidates/{self.cand_fe1}/interview-process",
                headers=self.int_headers,
                json={},
            ).status_code,
            403,
        )

        # Admin/HR -> metadata returns all 7 interview types & 4 decision options
        meta = self.client.get("/api/workflows/metadata", headers=self.admin_headers)
        self.assertEqual(meta.status_code, 200)
        self.assertIn("Custom Round", meta.json()["interview_types"])
        self.assertIn("Needs Further Review", meta.json()["decision_options"])

    def test_02_create_2_3_4_round_and_custom_round_workflows(self):
        # 1. Create a 2-round qualitative workflow for Accountant (Active)
        r_2 = self.client.post(
            "/api/workflows",
            headers=self.admin_headers,
            json={
                "name": "Accountant Lean Pipeline",
                "description": "2-round accounting assessment without mandatory numeric scores.",
                "job_master_id": self.jm_acct,
                "status": "active",
                "rounds": [
                    _round("HR Screening", "HR Screening", 30, scoring_enabled=False, instructions="Verify CPA status"),
                    _round("Accounts / Technical Interview", "Project / Domain Discussion", 60, allow_multiple=True, criteria="Strong GAAP knowledge"),
                ],
            },
        )
        self.assertEqual(r_2.status_code, 201, r_2.content)
        wf_2 = r_2.json()["workflow"]
        self.__class__.wf_acct_id = wf_2["id"]
        self.assertEqual(wf_2["round_count"], 2)
        self.assertEqual(wf_2["status"], "active")
        self.assertEqual(wf_2["current_version_number"], 1)
        self.assertIsNone(wf_2["rounds"][0]["min_passing_score"])

        # 2. Preview + Create 3-round workflow for Frontend Developer (Active)
        fe_rounds = [
            _round("HR Screening", "HR Screening", 30, scoring_enabled=False),
            _round("Technical Interview", "Technical Interview", 60, scoring_enabled=True, min_passing_score=75, instructions="Check React hooks & state"),
            _round("Final Management Round", "Final Management Round", 45, approval_required=True),
        ]
        prev = self.client.post(
            "/api/workflows/preview",
            headers=self.admin_headers,
            json={
                "name": "Frontend Standard 3-Round",
                "description": "3-step FE pipeline",
                "job_master_id": self.jm_fe,
                "rounds": fe_rounds,
            },
        )
        self.assertEqual(prev.status_code, 200)
        self.assertEqual(prev.json()["preview"]["total_rounds"], 3)
        self.assertEqual(prev.json()["preview"]["job_title"], "Frontend Developer")

        r_3 = self.client.post(
            "/api/workflows",
            headers=self.admin_headers,
            json={
                "name": "Frontend Standard 3-Round",
                "description": "3-step FE pipeline",
                "job_master_id": self.jm_fe,
                "status": "active",
                "rounds": fe_rounds,
            },
        )
        self.assertEqual(r_3.status_code, 201, r_3.content)
        self.__class__.wf_fe_id = r_3.json()["workflow"]["id"]

        # 3. Create 4-round workflow including a Custom Round for Senior Engineer
        r_4 = self.client.post(
            "/api/workflows",
            headers=self.super_headers,
            json={
                "name": "Senior Engineer 4-Round",
                "description": "Full engineering loop with custom architecture review",
                "job_master_id": self.jm_se,
                "status": "active",
                "rounds": [
                    _round("HR Screening", "HR Screening", 30),
                    _round("Coding / Practical Assessment", "Coding / Practical Assessment", 60, scoring_enabled=True, min_passing_score=80),
                    _round("Whiteboard Architecture Custom", "Custom Round", 60, is_mandatory=True, allow_multiple=True, instructions="Evaluate scalability"),
                    _round("Final Management Round", "Final Management Round", 45, is_mandatory=False),
                ],
            },
        )
        self.assertEqual(r_4.status_code, 201, r_4.content)
        wf_4 = r_4.json()["workflow"]
        self.__class__.wf_se_id = wf_4["id"]
        self.assertEqual(wf_4["round_count"], 4)
        self.assertEqual(wf_4["rounds"][2]["interview_type"], "Custom Round")
        self.assertEqual(wf_4["rounds"][2]["round_name"], "Whiteboard Architecture Custom")
        self.assertFalse(wf_4["rounds"][3]["is_mandatory"])

    def test_03_prevent_conflicting_active_workflows_and_duplicate_activate_deactivate(self):
        # Attempting to create a SECOND active workflow for Accountant without replace_existing -> 409 Conflict
        conflict_create = self.client.post(
            "/api/workflows",
            headers=self.admin_headers,
            json={
                "name": "Accountant Alternate Active",
                "job_master_id": self.jm_acct,
                "status": "active",
                "rounds": [_round("Quick Check", "HR Screening", 20)],
            },
        )
        self.assertEqual(conflict_create.status_code, 409)

        # Duplicate Accountant workflow creates an INACTIVE draft safely
        dup = self.client.post(
            f"/api/workflows/{self.wf_acct_id}/duplicate",
            headers=self.admin_headers,
            json={"name": "Accountant Alternate V2", "job_master_id": self.jm_acct},
        )
        self.assertEqual(dup.status_code, 201, dup.content)
        dup_wf = dup.json()["workflow"]
        self.assertEqual(dup_wf["status"], "inactive")
        self.assertEqual(dup_wf["round_count"], 2)

        # Trying to activate duplicate while wf_acct_id is still active without replace_existing -> 409
        act_fail = self.client.post(
            f"/api/workflows/{dup_wf['id']}/activate",
            headers=self.admin_headers,
            json={"replace_existing": False},
        )
        self.assertEqual(act_fail.status_code, 409)

        # Explicitly replace & activate via POST /api/jobs/{job_id}/workflow
        act_replace = self.client.post(
            f"/api/jobs/{self.jm_acct}/workflow",
            headers=self.admin_headers,
            json={"workflow_id": dup_wf["id"], "activate": True, "replace_existing": True},
        )
        self.assertEqual(act_replace.status_code, 200, act_replace.content)
        self.assertEqual(act_replace.json()["workflow"]["status"], "active")

        # Confirm original wf_acct_id was deactivated cleanly
        orig_after = self.client.get(f"/api/workflows/{self.wf_acct_id}", headers=self.admin_headers).json()["workflow"]
        self.assertEqual(orig_after["status"], "inactive")

        # Deactivate duplicate too and check GET /api/jobs/{id}/workflow shows active_workflow=None
        deact = self.client.post(f"/api/workflows/{dup_wf['id']}/deactivate", headers=self.admin_headers)
        self.assertEqual(deact.status_code, 200)
        self.assertEqual(deact.json()["workflow"]["status"], "inactive")
        job_wf = self.client.get(f"/api/jobs/{self.jm_acct}/workflow", headers=self.admin_headers).json()
        self.assertIsNone(job_wf["active_workflow"])

    def test_04_initiate_process_and_preserve_version_across_edits(self):
        # Cannot initiate interview process for an un-shortlisted candidate (cand_acct1)
        unshortlisted = self.client.post(
            f"/api/candidates/{self.cand_acct1}/interview-process",
            headers=self.admin_headers,
            json={},
        )
        self.assertEqual(unshortlisted.status_code, 400)

        # Initialize interview process for shortlisted cand_fe1 using FE workflow v1 (3 rounds)
        init1 = self.client.post(
            f"/api/candidates/{self.cand_fe1}/interview-process",
            headers=self.admin_headers,
            json={"shortlist_id": self.sl_fe1, "notes": "Kick off FE v1 loop"},
        )
        self.assertEqual(init1.status_code, 201, init1.content)
        proc1 = init1.json()["process"]
        self.assertEqual(proc1["workflow_version_number"], 1)
        self.assertEqual(proc1["round_count"], 3)
        self.assertEqual([r["round_name"] for r in proc1["rounds"]], [
            "HR Screening",
            "Technical Interview",
            "Final Management Round",
        ])

        # Shortlist automatically moved to 'Moved to Interview'
        sl_after = self.client.get(f"/api/shortlists/{self.sl_fe1}", headers=self.admin_headers).json()["shortlist"]
        self.assertEqual(sl_after["status"], "Moved to Interview")

        # Duplicate interview process initiation for same candidate + job -> 409 Conflict
        dup_proc = self.client.post(
            f"/api/candidates/{self.cand_fe1}/interview-process",
            headers=self.admin_headers,
            json={"shortlist_id": self.sl_fe1},
        )
        self.assertEqual(dup_proc.status_code, 409)

        # Now EDIT & REORDER the Frontend workflow (move Technical Interview first, add 4th Coding round -> creates Version 2!)
        edit_res = self.client.put(
            f"/api/workflows/{self.wf_fe_id}",
            headers=self.admin_headers,
            json={
                "name": "Frontend Reordered 4-Round",
                "description": "Reordered technical first and added live coding",
                "job_master_id": self.jm_fe,
                "status": "active",
                "change_note": "Technical-first reorder + coding challenge",
                "rounds": [
                    _round("Technical Interview", "Technical Interview", 60),
                    _round("HR Screening", "HR Screening", 30),
                    _round("Live Coding", "Coding / Practical Assessment", 60),
                    _round("Final Management Round", "Final Management Round", 45),
                ],
            },
        )
        self.assertEqual(edit_res.status_code, 200, edit_res.content)
        wf_v2 = edit_res.json()["workflow"]
        self.assertEqual(wf_v2["current_version_number"], 2)
        self.assertEqual(wf_v2["round_count"], 4)
        self.assertEqual([r["sequence_order"] for r in wf_v2["rounds"]], [1, 2, 3, 4])
        self.assertEqual(len(wf_v2["versions"]), 2)

        # Verify EXISTING cand_fe1 STILL retains original v1 (3 rounds, original order)!
        cand1_proc = self.client.get(
            f"/api/candidates/{self.cand_fe1}/interview-process",
            headers=self.admin_headers,
        ).json()["process"]
        self.assertEqual(cand1_proc["workflow_version_number"], 1)
        self.assertEqual(cand1_proc["round_count"], 3)
        self.assertEqual([r["round_name"] for r in cand1_proc["rounds"]], [
            "HR Screening",
            "Technical Interview",
            "Final Management Round",
        ])

        # Now initialize NEW shortlisted candidate cand_fe2 -> gets latest ACTIVE v2 (4 reordered rounds)!
        init2 = self.client.post(
            f"/api/candidates/{self.cand_fe2}/interview-process",
            headers=self.admin_headers,
            json={"shortlist_id": self.sl_fe2},
        )
        self.assertEqual(init2.status_code, 201, init2.content)
        proc2 = init2.json()["process"]
        self.assertEqual(proc2["workflow_version_number"], 2)
        self.assertEqual(proc2["round_count"], 4)
        self.assertEqual([r["round_name"] for r in proc2["rounds"]], [
            "Technical Interview",
            "HR Screening",
            "Live Coding",
            "Final Management Round",
        ])

    def test_05_interviewer_scoped_workflow_view_and_job_detail(self):
        # Assign cand_fe1 (and NOT cand_fe2) to interviewer
        assign = self.client.post(
            f"/api/candidates/{self.cand_fe1}/assignments",
            headers=self.admin_headers,
            json={"interviewer_user_id": "sub-int", "notes": "Assigned round"},
        )
        self.assertEqual(assign.status_code, 201)

        # Interviewer CAN view workflow process for assigned candidate (and only see process, not available_workflow mgmt field)
        int_proc = self.client.get(
            f"/api/candidates/{self.cand_fe1}/interview-process",
            headers=self.int_headers,
        )
        self.assertEqual(int_proc.status_code, 200)
        self.assertEqual(int_proc.json()["process"]["workflow_version_number"], 1)
        self.assertNotIn("available_workflow", int_proc.json())

        # Interviewer CANNOT view unassigned candidate's interview process (403 Forbidden)
        self.assertEqual(
            self.client.get(
                f"/api/candidates/{self.cand_fe2}/interview-process",
                headers=self.int_headers,
            ).status_code,
            403,
        )

        # Interviewer CANNOT access Job Master /api/jobs/{id}/workflow (403)
        self.assertEqual(
            self.client.get(f"/api/jobs/{self.jm_fe}/workflow", headers=self.int_headers).status_code,
            403,
        )

        # GET /api/jobs includes active_workflow summary for Admin/HR
        jobs_list = self.client.get("/api/jobs", headers=self.admin_headers).json()["jobs"]
        fe_job = next(j for j in jobs_list if j["id"] == self.jm_fe)
        self.assertIsNotNone(fe_job["active_workflow"])
        self.assertEqual(fe_job["active_workflow"]["round_count"], 4)
        self.assertEqual(fe_job["active_workflow"]["current_version_number"], 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
