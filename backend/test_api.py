"""
test_api.py - Verification script for ProofHire FastAPI Backend (Phase 3)
Creates sample PDF and DOCX resumes, uploads them WITH a job description,
prints the AI evaluation for each, and tests retrieval, re-evaluation and error handling.

Run while the server is up:  python test_api.py
"""

import os
import json
import urllib.request
import urllib.error
import pymupdf as fitz  # PyMuPDF
from docx import Document

BASE_URL = "http://127.0.0.1:8000"
JOB_TITLE = "Senior Cloud / DevOps Engineer"
JOB_DESCRIPTION = """Requirements:
- 5+ years of experience in cloud infrastructure or DevOps
- Hands-on Kubernetes and Docker in production
- Strong AWS experience (ECS, Lambda, S3, RDS)
- Infrastructure as code with Terraform
- CI/CD pipelines (GitHub Actions or similar)
- Nice to have: Go or Python scripting
- Nice to have: experience reducing cloud costs
"""
TEST_FILES_DIR = os.path.join(os.path.dirname(__file__), "test_samples")
os.makedirs(TEST_FILES_DIR, exist_ok=True)


def create_sample_pdf(file_path: str):
    """Generates a realistic test PDF resume."""
    doc = fitz.open()
    page = doc.new_page()
    text = (
        "Sarah Jenkins\n"
        "sarah.jenkins@example.com | (555) 234-5678 | Seattle, WA\n"
        "Senior Cloud Architect\n\n"
        "PROFESSIONAL SUMMARY\n"
        "Accomplished Cloud & DevOps Engineer with 7+ years architecting scalable cloud platforms.\n"
        "Expert in Docker, Kubernetes, AWS services, and automated CI/CD pipelines.\n\n"
        "TECHNICAL SKILLS\n"
        "Cloud: AWS (ECS, Lambda, S3, RDS), GCP, Azure\n"
        "DevOps: Docker, Kubernetes, Terraform, GitHub Actions\n"
        "Languages: Python, Go, Node.js, Bash\n\n"
        "EXPERIENCE\n"
        "Lead Infrastructure Architect - CloudPulse Systems (2021 - Present)\n"
        "- Spearheaded migration of 30+ legacy services to Kubernetes on AWS.\n"
        "- Reduced cloud infrastructure costs by 28% through autoscaling policies.\n"
    )
    rect = fitz.Rect(50, 50, 550, 750)
    page.insert_textbox(rect, text, fontsize=11, fontname="helv", align=0)
    doc.save(file_path)
    doc.close()
    print(f"Created test PDF: {file_path}")


def create_sample_docx(file_path: str):
    """Generates a realistic test DOCX resume."""
    doc = Document()
    doc.add_heading("Michael Chang", level=1)
    p_contact = doc.add_paragraph()
    p_contact.add_run("michael.chang@techcorp.io | +1-415-890-1234 | San Francisco, CA")
    
    doc.add_heading("Professional Summary", level=2)
    doc.add_paragraph(
        "Full Stack Developer with 5 years experience crafting modern React user interfaces "
        "and robust Node.js microservices. Proven record in PostgreSQL performance tuning."
    )
    
    doc.add_heading("Skills", level=2)
    doc.add_paragraph("React, TypeScript, Node.js, Express, PostgreSQL, Redis, Docker, Git")
    
    doc.add_heading("Work History", level=2)
    p_job = doc.add_paragraph()
    p_job.add_run("Senior Full Stack Developer - Apex Digital (2020 - Present)\n").bold = True
    p_job.add_run("- Built real-time analytics dashboard in React serving 50k daily active users.\n")
    p_job.add_run("- Designed REST and GraphQL APIs backed by PostgreSQL with sub-50ms latency.")
    
    doc.save(file_path)
    print(f"Created test DOCX: {file_path}")


def test_endpoint(name: str, method: str, path: str, data=None, headers=None):
    """Helper to test HTTP endpoints and print response."""
    url = f"{BASE_URL}{path}"
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req) as response:
            status_code = response.getcode()
            body = response.read().decode("utf-8")
            print(f"\n[PASS] {name} -> Status: {status_code}")
            try:
                parsed = json.loads(body)
                print(json.dumps(parsed, indent=2)[:500] + ("..." if len(body) > 500 else ""))
                return status_code, parsed
            except Exception:
                print(body[:300])
                return status_code, body
    except urllib.error.HTTPError as e:
        status_code = e.code
        body = e.read().decode("utf-8")
        print(f"\n[HTTP {status_code}] {name} -> {body}")
        try:
            return status_code, json.loads(body)
        except Exception:
            return status_code, body
    except Exception as e:
        print(f"\n[FAIL] {name} -> Error: {e}")
        return None, str(e)


def print_evaluations(upload_result: dict):
    """Readable summary of what the AI agent decided for each uploaded resume."""
    job = upload_result.get("job") or {}
    print(f"\n--- Requirement checklist ({job.get('requirements_source')}) ---")
    for r in job.get("requirements") or []:
        print(f"  {r['id']} [{r['importance']}] {r['requirement']}")
    for c in upload_result["candidates"]:
        print(f"\n--- {c['name']}: {c['fitScore']} ({c['fitBand']}) via {c['evaluationStatus']} ---")
        if c.get("evaluationError"):
            print(f"  ! LLM error, heuristic used: {c['evaluationError'][:200]}")
        for m in c["requirementMatches"]:
            tick = "verified" if m["evidenceVerified"] else "no quote"
            print(f"  {m['id']} {m['statusLabel']:<15} ({tick}) {m['evidence'][:90]}")


def run_tests():
    print("==================================================")
    print("      ProofHire Backend Verification Suite        ")
    print("==================================================")

    # 1. Health check + which LLM is active
    test_endpoint("1. Health Check", "GET", "/")
    test_endpoint("1b. LLM Status", "GET", "/api/llm/status")

    # 2. Generate test resumes
    pdf_path = os.path.join(TEST_FILES_DIR, "Sarah_Jenkins_Resume.pdf")
    docx_path = os.path.join(TEST_FILES_DIR, "Michael_Chang_Resume.docx")
    create_sample_pdf(pdf_path)
    create_sample_docx(docx_path)

    # 3. Test Multipart Upload
    boundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW"
    body_bytes = bytearray()

    # Job description form fields
    for field, value in (("job_title", JOB_TITLE), ("job_description", JOB_DESCRIPTION)):
        body_bytes.extend(f"--{boundary}\r\n".encode())
        body_bytes.extend(f'Content-Disposition: form-data; name="{field}"\r\n\r\n'.encode())
        body_bytes.extend(value.encode("utf-8"))
        body_bytes.extend(b"\r\n")

    # Add PDF
    with open(pdf_path, "rb") as f:
        pdf_data = f.read()
    body_bytes.extend(f"--{boundary}\r\n".encode())
    body_bytes.extend(b'Content-Disposition: form-data; name="files"; filename="Sarah_Jenkins_Resume.pdf"\r\n')
    body_bytes.extend(b'Content-Type: application/pdf\r\n\r\n')
    body_bytes.extend(pdf_data)
    body_bytes.extend(b"\r\n")

    # Add DOCX
    with open(docx_path, "rb") as f:
        docx_data = f.read()
    body_bytes.extend(f"--{boundary}\r\n".encode())
    body_bytes.extend(b'Content-Disposition: form-data; name="files"; filename="Michael_Chang_Resume.docx"\r\n')
    body_bytes.extend(b'Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n')
    body_bytes.extend(docx_data)
    body_bytes.extend(b"\r\n")

    body_bytes.extend(f"--{boundary}--\r\n".encode())

    upload_headers = {
        "Content-Type": f"multipart/form-data; boundary={boundary}"
    }

    status, upload_result = test_endpoint(
        "2. Upload Multiple Resumes (PDF & DOCX)",
        "POST",
        "/api/resumes/upload",
        data=bytes(body_bytes),
        headers=upload_headers
    )

    candidate_id = 1
    if isinstance(upload_result, dict) and upload_result.get("candidates"):
        candidate_id = upload_result["candidates"][0]["id"]
        print_evaluations(upload_result)

    # 4. Test List Candidates
    test_endpoint("3. List All Candidates", "GET", "/api/candidates")

    # 5. Test Get Candidate by ID
    test_endpoint(f"4. Get Candidate by ID ({candidate_id})", "GET", f"/api/candidates/{candidate_id}")

    # 6. Test Get Resume Text by ID
    test_endpoint(f"5. Get Candidate Resume Text ({candidate_id})", "GET", f"/api/candidates/{candidate_id}/resume")

    # 6b. Re-evaluate one candidate against the stored job
    test_endpoint(f"5b. Re-evaluate Candidate ({candidate_id})", "POST", f"/api/candidates/{candidate_id}/evaluate")

    # 7. Test 404 on invalid candidate ID
    test_endpoint("6. Error Handling: Non-existent Candidate (ID: 99999)", "GET", "/api/candidates/99999")

    # 8. Test File Type Validation Error (.txt file upload attempt)
    bad_boundary = "----WebKitFormBoundaryBadFileTest"
    bad_bytes = bytearray()
    bad_bytes.extend(f"--{bad_boundary}\r\n".encode())
    bad_bytes.extend(b'Content-Disposition: form-data; name="files"; filename="invalid_resume.txt"\r\n')
    bad_bytes.extend(b'Content-Type: text/plain\r\n\r\n')
    bad_bytes.extend(b"This is a text file, not a PDF or DOCX.\r\n")
    bad_bytes.extend(f"--{bad_boundary}--\r\n".encode())
    
    test_endpoint(
        "7. Error Handling: Invalid File Type Validation",
        "POST",
        "/api/resumes/upload",
        data=bytes(bad_bytes),
        headers={"Content-Type": f"multipart/form-data; boundary={bad_boundary}"}
    )

    print("\n==================================================")
    print("      Verification Suite Completed!               ")
    print("==================================================")


if __name__ == "__main__":
    run_tests()
