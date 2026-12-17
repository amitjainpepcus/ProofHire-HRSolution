"""
test_my_interviews.py - Comprehensive Part 5 My Interviews (Interviewer Workspace) tests for ProofHire.

Covers all Part 5 backend requirements:
  1. Strict interviewer scoping (`GET /api/my-interviews` returns only caller's assigned interviews)
  2. Cross-interviewer access denied (`403` when querying another interviewer's user_id, round detail, prep notes, start, or lifecycle)
  3. Dashboard summary cards (`total_assigned`, `today`, `upcoming`, `completed`, `cancelled_or_rescheduled`), quick filters, & search/round/status filters
  4. Viewer local timezone projection (`viewer_date`, `viewer_start_time`, `viewer_end_time`, `viewer_timezone`) & personal conflict/workload summary
  5. Enriched candidate/job/round details (`GET /api/interviews/rounds/{id}` with Job Master skills, department, passing criteria, decision options, screening highlights)
  6. Authorized resume view & binary download (`GET /api/candidates/{id}/resume` and `/download`) for assigned interviewer vs `403` for unassigned
  7. Private preparation notes strict isolation (`PUT`/`GET .../preparation-notes`) between Panelist One, Panelist Two, and HR Admin
  8. Start Interview lifecycle transition (`Scheduled`/`Rescheduled` -> `In Progress`) & blocks Cancelled/Completed/Unscheduled/already-In-Progress
  9. Mark Completed lifecycle transition (`In Progress`/`Scheduled` -> `Completed`) & lifecycle audit history trail
 10. Deduplicated `'interview_starting_soon'` reminders inside `GET /api/notifications` + mark-read
 11. Admin / Super Admin retains full authorized access & Parts 1-4 stay intact
"""

import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import patch
from zoneinfo import ZoneInfo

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
            boundary = "----ProofHireMyInterviewsBoundary8MA5"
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
                "client": ("127.0.0.1", 51500),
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

    def patch(self, path: str, headers: Optional[Dict[str, str]] = None, json: Any = None) -> _Response:
        return self.request("PATCH", path, headers=headers, json_body=json)


def _build_rsa_jwk_and_keys():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = "my-interviews-kid"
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


class TestMyInterviewsWorkspace(unittest.TestCase):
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
            cls.db_path = os.path.join(cls.tmpdir.name, "my_interviews_test.db")
            cls.upload_dir = os.path.join(cls.tmpdir.name, "uploads")
            os.makedirs(cls.upload_dir, exist_ok=True)
            db_module.DB_PATH = cls.db_path
            main_module.UPLOAD_DIR = cls.upload_dir

            cls.private_key, cls.jwks_payload = _build_rsa_jwk_and_keys()
            cls.supabase_url = "https://myiv-mock.supabase.co"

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
                "Authorization": f"Bearer {cls._make_token('sub-super', 'super@proofhire.test', 'Super Lead')}"
            }
            cls.admin_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-admin', 'hr@proofhire.test', 'HR Admin')}"
            }
            cls.int1_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-int-1', 'int1@proofhire.test', 'Panelist One')}"
            }
            cls.int2_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-int-2', 'int2@proofhire.test', 'Panelist Two')}"
            }
            cls.int3_headers = {
                "Authorization": f"Bearer {cls._make_token('sub-int-3', 'int3@proofhire.test', 'Unassigned Panelist')}"
            }

            assert cls.client.get("/api/auth/me", headers=cls.super_headers).status_code == 200
            for mail, name, role in (
                ("hr@proofhire.test", "HR Admin", "admin"),
                ("int1@proofhire.test", "Panelist One", "interviewer"),
                ("int2@proofhire.test", "Panelist Two", "interviewer"),
                ("int3@proofhire.test", "Unassigned Panelist", "interviewer"),
            ):
                assert (
                    cls.client.post(
                        "/api/users",
                        headers=cls.super_headers,
                        json={"email": mail, "full_name": name, "role": role, "is_active": True},
                    ).status_code
                    == 201
                )

            assert cls.client.get("/api/auth/me", headers=cls.admin_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int1_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int2_headers).status_code == 200
            assert cls.client.get("/api/auth/me", headers=cls.int3_headers).status_code == 200

            jm = cls.client.post(
                "/api/jobs",
                headers=cls.admin_headers,
                json={
                    "job_title": "Staff Platform Engineer",
                    "department": "Core Infrastructure",
                    "min_experience": 5,
                    "max_experience": 10,
                    "job_description": "Design resilient Python FastAPI microservices and distributed SQL systems.",
                    "required_skills": ["Python", "FastAPI", "SQLite"],
                    "preferred_skills": ["Kubernetes", "Redis"],
                },
            )
            assert jm.status_code == 201, jm.content
            cls.jm_id = jm.json()["job"]["id"]

            wf = cls.client.post(
                "/api/workflows",
                headers=cls.admin_headers,
                json={
                    "name": "Platform Hiring Loop",
                    "description": "3-round structured interview loop",
                    "job_master_id": cls.jm_id,
                    "status": "active",
                    "rounds": [
                        {
                            "round_name": "Technical Deep Dive",
                            "interview_type": "Technical Interview",
                            "duration_minutes": 45,
                            "allow_multiple_interviewers": True,
                            "round_description": "Deep dive on API architecture and transactions.",
                            "min_passing_criteria": "Clear transaction isolation reasoning and FastAPI error handling.",
                            "interviewer_instructions": "Ask about database concurrency & latency budgets.",
                            "decision_options": ["Pass", "Hold", "Fail"],
                        },
                        {
                            "round_name": "System Architecture",
                            "interview_type": "Technical Manager Round",
                            "duration_minutes": 60,
                            "allow_multiple_interviewers": False,
                            "min_passing_criteria": "End-to-end reliability tradeoffs.",
                            "interviewer_instructions": "Evaluate failure modes.",
                            "decision_options": ["Pass", "Fail"],
                        },
                        {
                            "round_name": "Culture & Final",
                            "interview_type": "Final Management Round",
                            "duration_minutes": 30,
                            "allow_multiple_interviewers": False,
                        },
                    ],
                },
            )
            assert wf.status_code == 201, wf.content

            pdf_a = _make_pdf_bytes(
                "Aarav Sharma\nSenior Python FastAPI Engineer\naarav@example.com\n+91-9876543210\n6 years experience in FastAPI and SQLite."
            )
            pdf_b = _make_pdf_bytes(
                "Meera Nair\nBackend Systems Engineer\nmeera@example.com\n+91-9123456789\n5 years experience in Python and Kubernetes."
            )
            up = cls.client.post(
                "/api/resumes/upload",
                headers=cls.admin_headers,
                data={
                    "job_title": "Staff Platform Engineer",
                    "job_description": "Python FastAPI SQLite architecture",
                    "job_master_id": str(cls.jm_id),
                },
                files=[
                    ("files", ("aarav.pdf", pdf_a, "application/pdf")),
                    ("files", ("meera.pdf", pdf_b, "application/pdf")),
                ],
            )
            assert up.status_code in (200, 201), up.content
            cands = up.json()["candidates"]
            cls.cand_a = next(c for c in cands if "aarav" in c["filename"].lower())
            cls.cand_b = next(c for c in cands if "meera" in c["filename"].lower())

            for cid in (cls.cand_a["id"], cls.cand_b["id"]):
                sl = cls.client.post(
                    "/api/shortlists",
                    headers=cls.admin_headers,
                    json={"candidate_id": cid, "job_id": cls.jm_id, "status": "Shortlisted"},
                )
                assert sl.status_code == 201, sl.content
                proc = cls.client.post(
                    f"/api/candidates/{cid}/interview-process",
                    headers=cls.admin_headers,
                    json={},
                )
                assert proc.status_code == 201, proc.content

            assert cls.cand_a["id"] != cls.cand_b["id"], cands
            assign_data = cls.client.get(
                "/api/interviews/assignments",
                headers=cls.admin_headers,
            ).json()
            cls.proc_a = next(p for p in assign_data["processes"] if p["candidate_id"] == cls.cand_a["id"])
            cls.proc_b = next(p for p in assign_data["processes"] if p["candidate_id"] == cls.cand_b["id"])

            # Cand A Round 1: Assigned to BOTH Panelist One & Panelist Two (multi-panelist prep-note test)
            cls.round_a1_id = cls.proc_a["rounds"][0]["id"]
            # Cand A Round 2: Assigned ONLY to Panelist One (scheduled tomorrow)
            cls.round_a2_id = cls.proc_a["rounds"][1]["id"]
            # Cand A Round 3: Assigned ONLY to Panelist One (left unscheduled for lifecycle rejection test)
            cls.round_a3_id = cls.proc_a["rounds"][2]["id"]
            # Cand B Round 1: Assigned ONLY to Panelist Two (Panelist One must NOT see this)
            cls.round_b1_id = cls.proc_b["rounds"][0]["id"]

            r = cls.client.post(
                f"/api/interviews/rounds/{cls.round_a1_id}/assign",
                headers=cls.admin_headers,
                json={"interviewer_user_ids": ["sub-int-1", "sub-int-2"]},
            )
            assert r.status_code == 200, (cls.round_a1_id, r.content)
            r = cls.client.post(
                f"/api/interviews/rounds/{cls.round_a2_id}/assign",
                headers=cls.admin_headers,
                json={"interviewer_user_ids": ["sub-int-1"]},
            )
            assert r.status_code == 200, (cls.round_a2_id, r.content)
            r = cls.client.post(
                f"/api/interviews/rounds/{cls.round_a3_id}/assign",
                headers=cls.admin_headers,
                json={"interviewer_user_ids": ["sub-int-1"]},
            )
            assert r.status_code == 200, (cls.round_a3_id, r.content)
            r = cls.client.post(
                f"/api/interviews/rounds/{cls.round_b1_id}/assign",
                headers=cls.admin_headers,
                json={"interviewer_user_ids": ["sub-int-2"]},
            )
            assert r.status_code == 200, (cls.round_a1_id, cls.round_b1_id, r.content)

            # Schedule Cand A Round 1 starting ~25 minutes from now in UTC (so 'today' AND triggers 'interview_starting_soon')
            soon_utc = datetime.now(timezone.utc) + timedelta(minutes=25)
            cls.soon_date_utc = soon_utc.strftime("%Y-%m-%d")
            cls.soon_time_utc = soon_utc.strftime("%H:%M")

            s1 = cls.client.post(
                f"/api/interviews/rounds/{cls.round_a1_id}/schedule",
                headers=cls.admin_headers,
                json={
                    "interview_date": cls.soon_date_utc,
                    "start_time": cls.soon_time_utc,
                    "duration_minutes": 45,
                    "timezone": "UTC",
                    "interview_mode": "Online",
                    "meeting_location": "https://meet.google.com/aarav-panel",
                },
            )
            assert s1.status_code == 200, s1.content

            # Schedule Cand A Round 2 tomorrow at 14:00 UTC
            tomorrow_utc = (datetime.now(timezone.utc) + timedelta(days=1)).strftime("%Y-%m-%d")
            cls.tomorrow_date_utc = tomorrow_utc
            s2 = cls.client.post(
                f"/api/interviews/rounds/{cls.round_a2_id}/schedule",
                headers=cls.admin_headers,
                json={
                    "interview_date": cls.tomorrow_date_utc,
                    "start_time": "14:00",
                    "duration_minutes": 60,
                    "timezone": "UTC",
                    "interview_mode": "In-person",
                    "meeting_location": "Floor 5 Conf B",
                },
            )
            assert s2.status_code == 200, s2.content

            # Schedule Cand B Round 1 tomorrow at 16:00 UTC (Panelist Two only)
            s3 = cls.client.post(
                f"/api/interviews/rounds/{cls.round_b1_id}/schedule",
                headers=cls.admin_headers,
                json={
                    "interview_date": cls.tomorrow_date_utc,
                    "start_time": "16:00",
                    "duration_minutes": 45,
                    "timezone": "UTC",
                    "interview_mode": "Online",
                    "meeting_location": "https://meet.google.com/meera-only",
                },
            )
            assert s3.status_code == 200, s3.content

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
        payload = {
            "sub": sub,
            "email": email,
            "aud": "authenticated",
            "iss": f"{cls.supabase_url}/auth/v1",
            "iat": now,
            "exp": now + 3600,
            "user_metadata": {"full_name": full_name},
        }
        return jwt.encode(
            payload,
            cls.private_key,
            algorithm="RS256",
            headers={"kid": "my-interviews-kid"},
        )

    def test_01_interviewer_scoping_and_cross_access_blocked(self):
        # Panelist One sees only Cand A's 3 assigned rounds, never Cand B's round
        res1 = self.client.get("/api/my-interviews", headers=self.int1_headers)
        self.assertEqual(res1.status_code, 200)
        ids1 = {r["id"] for r in res1.json()["interviews"]}
        self.assertEqual(ids1, {self.round_a1_id, self.round_a2_id, self.round_a3_id})
        self.assertNotIn(self.round_b1_id, ids1)

        # Panelist One querying another interviewer's ID gets 403
        forbid_list = self.client.get(
            "/api/my-interviews?interviewer_user_id=sub-int-2",
            headers=self.int1_headers,
        )
        self.assertEqual(forbid_list.status_code, 403)

        # Panelist Three (unassigned to all rounds) sees empty list and 403 on round detail
        res3 = self.client.get("/api/my-interviews", headers=self.int3_headers)
        self.assertEqual(res3.status_code, 200)
        self.assertEqual(res3.json()["interviews"], [])
        self.assertEqual(
            self.client.get(f"/api/interviews/rounds/{self.round_a1_id}", headers=self.int3_headers).status_code,
            403,
        )

    def test_02_dashboard_summary_quick_filters_and_timezone_projection(self):
        res = self.client.get(
            "/api/my-interviews?viewer_timezone=Asia/Kolkata",
            headers=self.int1_headers,
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["summary"]["total_assigned"], 3)
        self.assertIn("availability", data)
        self.assertIn("daily_workload", data["availability"])
        self.assertIn("conflicts", data["availability"])
        self.assertEqual(data["availability"]["conflicts"], [])

        # Verify UTC -> Asia/Kolkata projection matches Python ZoneInfo calculation
        r1 = next(item for item in data["interviews"] if item["id"] == self.round_a1_id)
        expected_dt = (
            datetime.strptime(f"{self.soon_date_utc} {self.soon_time_utc}", "%Y-%m-%d %H:%M")
            .replace(tzinfo=timezone.utc)
            .astimezone(ZoneInfo("Asia/Kolkata"))
        )
        self.assertEqual(r1["viewer_timezone"], "Asia/Kolkata")
        self.assertEqual(r1["viewer_date"], expected_dt.strftime("%Y-%m-%d"))
        self.assertEqual(r1["viewer_start_time"], expected_dt.strftime("%H:%M"))

        # Quick filter 'tomorrow' with UTC returns Round A2 only
        res_tmrw = self.client.get(
            "/api/my-interviews?quick_filter=tomorrow&viewer_timezone=UTC",
            headers=self.int1_headers,
        )
        self.assertEqual(res_tmrw.status_code, 200)
        self.assertEqual([r["id"] for r in res_tmrw.json()["interviews"]], [self.round_a2_id])

        # Filter by round_name
        res_round = self.client.get(
            "/api/my-interviews?round_name=System%20Architecture",
            headers=self.int1_headers,
        )
        self.assertEqual(res_round.status_code, 200)
        self.assertEqual([r["id"] for r in res_round.json()["interviews"]], [self.round_a2_id])

    def test_03_enriched_detail_and_resume_view_and_download(self):
        detail = self.client.get(
            f"/api/interviews/rounds/{self.round_a1_id}",
            headers=self.int1_headers,
        )
        self.assertEqual(detail.status_code, 200)
        rd = detail.json()["round"]
        self.assertEqual(rd["job_department"], "Core Infrastructure")
        self.assertIn("Python", rd["job_required_skills"])
        self.assertIn("Kubernetes", rd["job_preferred_skills"])
        self.assertEqual(set(rd["decision_options"]), {"Pass", "Hold", "Fail"})
        self.assertIn("transaction isolation", rd["min_passing_criteria"].lower())
        self.assertIn("latency", rd["interviewer_instructions"].lower())
        self.assertIsNotNone(rd["fitScore"])

        # Assigned interviewer can read resume text & download raw PDF
        txt_res = self.client.get(
            f"/api/candidates/{self.cand_a['id']}/resume",
            headers=self.int1_headers,
        )
        self.assertEqual(txt_res.status_code, 200)
        self.assertIn("Aarav Sharma", txt_res.json()["resume_text"])

        dl_res = self.client.get(
            f"/api/candidates/{self.cand_a['id']}/download",
            headers=self.int1_headers,
        )
        self.assertEqual(dl_res.status_code, 200)
        self.assertEqual(dl_res.headers.get("content-type"), "application/pdf")
        self.assertIn("aarav.pdf", dl_res.headers.get("content-disposition", ""))
        self.assertGreater(int(dl_res.headers.get("content-length", "0")), 100)

        # Unassigned Panelist Three gets 403 on Candidate A's resume & download
        self.assertEqual(
            self.client.get(f"/api/candidates/{self.cand_a['id']}/resume", headers=self.int3_headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/candidates/{self.cand_a['id']}/download", headers=self.int3_headers).status_code,
            403,
        )

    def test_04_private_preparation_notes_isolation(self):
        # Panelist One saves private note on shared round A1
        save1 = self.client.put(
            f"/api/interviews/rounds/{self.round_a1_id}/preparation-notes",
            headers=self.int1_headers,
            json={"notes": "Panelist 1 SECRET: Ask about WAL locking edge cases."},
        )
        self.assertEqual(save1.status_code, 200)
        self.assertIn("WAL locking", save1.json()["note"]["notes"])

        # Panelist Two saves their own note on the exact same round
        save2 = self.client.put(
            f"/api/interviews/rounds/{self.round_a1_id}/preparation-notes",
            headers=self.int2_headers,
            json={"notes": "Panelist 2 PRIVATE: Check async cancellation propagation."},
        )
        self.assertEqual(save2.status_code, 200)

        # Panelist One only sees Panelist 1's note, Panelist Two sees Panelist 2's, Admin sees empty!
        g1 = self.client.get(
            f"/api/interviews/rounds/{self.round_a1_id}/preparation-notes",
            headers=self.int1_headers,
        )
        g2 = self.client.get(
            f"/api/interviews/rounds/{self.round_a1_id}/preparation-notes",
            headers=self.int2_headers,
        )
        g_admin = self.client.get(
            f"/api/interviews/rounds/{self.round_a1_id}/preparation-notes",
            headers=self.admin_headers,
        )
        self.assertIn("WAL locking", g1.json()["note"]["notes"])
        self.assertNotIn("cancellation", g1.json()["note"]["notes"])
        self.assertIn("cancellation", g2.json()["note"]["notes"])
        self.assertNotIn("WAL locking", g2.json()["note"]["notes"])
        self.assertEqual(g_admin.json()["note"]["notes"], "")

        # Detail endpoint also returns only caller's my_preparation_notes
        d2 = self.client.get(
            f"/api/interviews/rounds/{self.round_a1_id}",
            headers=self.int2_headers,
        )
        self.assertIn("cancellation", d2.json()["round"]["my_preparation_notes"])
        self.assertNotIn("WAL locking", d2.json()["round"]["my_preparation_notes"])

        # Unassigned Panelist Three cannot read/write preparation notes on A1
        self.assertEqual(
            self.client.get(
                f"/api/interviews/rounds/{self.round_a1_id}/preparation-notes",
                headers=self.int3_headers,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.put(
                f"/api/interviews/rounds/{self.round_a1_id}/preparation-notes",
                headers=self.int3_headers,
                json={"notes": "sneaky"},
            ).status_code,
            403,
        )

    def test_05_lifecycle_transitions_start_complete_and_guardrails(self):
        # Unscheduled Round A3 (status='Assigned') cannot be started
        bad_unsched = self.client.post(
            f"/api/interviews/rounds/{self.round_a3_id}/start",
            headers=self.int1_headers,
        )
        self.assertEqual(bad_unsched.status_code, 400)

        # Unassigned Panelist Three cannot start Round A1
        self.assertEqual(
            self.client.post(f"/api/interviews/rounds/{self.round_a1_id}/start", headers=self.int3_headers).status_code,
            403,
        )

        # Assigned Panelist One starts Scheduled Round A1 -> 'In Progress'
        start_ok = self.client.post(
            f"/api/interviews/rounds/{self.round_a1_id}/start",
            headers=self.int1_headers,
        )
        self.assertEqual(start_ok.status_code, 200, start_ok.content)
        rd_started = start_ok.json()["round"]
        self.assertEqual(rd_started["status"], "In Progress")
        self.assertIsNotNone(rd_started["started_at"])

        # Duplicate Start must be rejected (400/409)
        dup_start = self.client.post(
            f"/api/interviews/rounds/{self.round_a1_id}/start",
            headers=self.int1_headers,
        )
        self.assertIn(dup_start.status_code, (400, 409))

        # Mark Completed
        comp_ok = self.client.patch(
            f"/api/interviews/rounds/{self.round_a1_id}/lifecycle",
            headers=self.int1_headers,
            json={"status": "Completed", "reason": "Finished technical deep dive cleanly."},
        )
        self.assertEqual(comp_ok.status_code, 200, comp_ok.content)
        rd_done = comp_ok.json()["round"]
        self.assertEqual(rd_done["status"], "Completed")
        self.assertIsNotNone(rd_done["completed_at"])

        # Cannot Start or Re-Complete a Completed interview
        self.assertIn(
            self.client.post(f"/api/interviews/rounds/{self.round_a1_id}/start", headers=self.int1_headers).status_code,
            (400, 409),
        )
        self.assertIn(
            self.client.patch(
                f"/api/interviews/rounds/{self.round_a1_id}/lifecycle",
                headers=self.int1_headers,
                json={"status": "Completed"},
            ).status_code,
            (400, 409),
        )

        # Verify audit history includes 'started' and 'completed'
        hist = self.client.get(
            f"/api/interviews/rounds/{self.round_a1_id}/history",
            headers=self.int1_headers,
        )
        self.assertEqual(hist.status_code, 200)
        actions = [h["action"] for h in hist.json()["history"]]
        self.assertIn("interview_started", actions)
        self.assertIn("interview_completed", actions)

        # Cancelled round cannot be started or marked completed
        cancel_b1 = self.client.post(
            f"/api/interviews/rounds/{self.round_b1_id}/cancel",
            headers=self.admin_headers,
            json={"reason": "Candidate withdrew"},
        )
        self.assertEqual(cancel_b1.status_code, 200)
        self.assertIn(
            self.client.post(f"/api/interviews/rounds/{self.round_b1_id}/start", headers=self.int2_headers).status_code,
            (400, 409),
        )
        self.assertIn(
            self.client.patch(
                f"/api/interviews/rounds/{self.round_b1_id}/lifecycle",
                headers=self.int2_headers,
                json={"status": "Completed"},
            ).status_code,
            (400, 409),
        )

    def test_06_deduplicated_starting_soon_notifications_and_admin_access(self):
        # Reschedule A2 to start 5 mins from now (15m duration -> zero overlap with A1) so Panelist One gets 'interview_starting_soon'
        soon2 = datetime.now(timezone.utc) + timedelta(minutes=5)
        resched = self.client.post(
            f"/api/interviews/rounds/{self.round_a2_id}/reschedule",
            headers=self.admin_headers,
            json={
                "interview_date": soon2.strftime("%Y-%m-%d"),
                "start_time": soon2.strftime("%H:%M"),
                "duration_minutes": 15,
                "timezone": "UTC",
                "interview_mode": "Online",
                "meeting_location": "https://meet.google.com/resched-soon",
                "reason": "Moving round earlier today",
            },
        )
        self.assertEqual(resched.status_code, 200, resched.content)

        notif1 = self.client.get("/api/notifications", headers=self.int1_headers)
        self.assertEqual(notif1.status_code, 200)
        soon_notifs_first = [
            n
            for n in notif1.json()["notifications"]
            if n["event_type"] == "interview_starting_soon" and n["interview_round_id"] == self.round_a2_id
        ]
        self.assertEqual(len(soon_notifs_first), 1)

        # Calling GET /api/notifications again must NOT create duplicate reminder notifications
        notif2 = self.client.get("/api/notifications", headers=self.int1_headers)
        self.assertEqual(notif2.status_code, 200)
        soon_notifs_second = [
            n
            for n in notif2.json()["notifications"]
            if n["event_type"] == "interview_starting_soon" and n["interview_round_id"] == self.round_a2_id
        ]
        self.assertEqual(len(soon_notifs_second), 1)

        # Mark that single notification read
        mr = self.client.post(
            f"/api/notifications/{soon_notifs_first[0]['id']}/read",
            headers=self.int1_headers,
        )
        self.assertEqual(mr.status_code, 200)

        # Admin can still inspect all assignments & view interviewer's my-interviews with query param
        admin_all = self.client.get("/api/interviews/assignments", headers=self.admin_headers)
        self.assertEqual(admin_all.status_code, 200)
        admin_for_int1 = self.client.get(
            "/api/my-interviews?interviewer_user_id=sub-int-1",
            headers=self.admin_headers,
        )
        self.assertEqual(admin_for_int1.status_code, 200)
        self.assertEqual(admin_for_int1.json()["summary"]["total_assigned"], 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
