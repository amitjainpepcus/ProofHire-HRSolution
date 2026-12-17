# ProofHire – Project Overview & Team Handover Briefing

> **Project Mission**: ProofHire is an intelligent, transparent resume screening platform that evaluates candidate resumes against target job specifications, providing explainable match scores, evidence-based citations, and targeted interview questions.

---

## 1. Executive Summary

ProofHire addresses the black-box problem in traditional Applicant Tracking Systems (ATS). Instead of vague percentage rankings, ProofHire provides:
1. **Explainable AI Fit Scores**: Clear scoring (Strong Fit, Good Fit, Moderate Fit, Low Fit) linked directly to job requirements.
2. **Resume Citations**: Concrete evidence pulled directly from the candidate's resume for every requirement.
3. **Actionable Interview Insights**: Tailored interview questions and gap analyses for hiring managers.
4. **Side-by-Side Comparison**: Direct head-to-head evaluation of top candidates.

---

## 2. Current Architecture & Tech Stack

```mermaid
graph TD
    A[React 18 Frontend - Tailwind CSS] -->|REST API Calls| B[FastAPI Backend - Python 3]
    B -->|Parse PDF / DOCX| C[PyMuPDF & python-docx]
    B -->|Store Records & Text| D[(SQLite Database - proofhire.db)]
    B -->|Save Uploads| E[Uploads Folder]
    B -->|Phase 3| F[AI Evaluation Agent - Claude / Gemini + evidence check]
```

### Frontend (`/src`)
- **Technology**: React 18, JavaScript (no TypeScript), Tailwind CSS, Lucide React icons.
- **Key Modules**:
  - `ResumeUploadScreen`: Target job specification form + multi-file drag-and-drop resume uploader (PDF/DOCX).
  - `CandidateListScreen`: Searchable, filterable candidate rankings with AI fit badges, comparison selection, and deletion controls.
  - `CandidateProfileScreen`: In-depth candidate view with contact info, strengths/gaps, cited requirement matches, 1-click copyable interview questions, and raw extracted resume text from SQLite.
  - `CandidateComparisonScreen`: Side-by-side comparison of 2 selected candidates.
  - `services/api.js`: Unified API layer connecting frontend directly to FastAPI endpoints.

### Backend (`/backend`)
- **Technology**: Python 3.12, FastAPI, Uvicorn, SQLite3, PyMuPDF, python-docx.
- **Key Modules**:
  - `main.py`: REST API routing, CORS handling (`localhost:3000`), OpenAPI documentation (`/docs`).
  - `database.py`: SQLite connection and queries (`init_db`, `insert_candidate`, `get_all_candidates`, `get_candidate_by_id`, `delete_candidate_by_id`, `delete_all_candidates`).
  - `resume_parser.py`: PDF (`pymupdf`) and DOCX (`python-docx`) text extractors with contact detail regex parsing and heuristic profile enrichment.
  - `uploads/`: Physical storage directory for received resume files.
  - `proofhire.db`: Lightweight, persistent SQLite database.

---

## 3. What Has Been Completed So Far (Phases 1 & 2)

| Feature | Status | Details |
|---|:---:|---|
| **Modern React UI** | ✅ Completed | Fully responsive, tabbed workflow (Upload, List, Profile, Compare). |
| **FastAPI Backend** | ✅ Completed | High-performance asynchronous REST endpoints. |
| **File Ingestion Engine** | ✅ Completed | Supports batch uploading of `.pdf` and `.docx` resumes. |
| **Text Extraction** | ✅ Completed | High-fidelity text extraction using PyMuPDF and python-docx. |
| **SQLite Persistence** | ✅ Completed | Stores candidate metadata, contact info, file paths, and extracted text. |
| **Frontend-Backend Bridge** | ✅ Completed | Seamless real-time state sync with zero page reloads. |
| **Delete & Reset Features** | ✅ Completed | Single-record delete and complete database purge with sequence reset. |
| **Clean Initial State** | ✅ Completed | Removed all mock/demo resumes; starts fresh from candidate #1. |
| **Phase 3 AI Agent** | ✅ Completed | See section 6. |

---

## 4. Current API Endpoints

- `POST /api/resumes/upload`: Accepts `multipart/form-data` with multiple resumes.
- `GET /api/candidates`: Returns all candidates stored in SQLite.
- `GET /api/candidates/{id}`: Returns full candidate record, profile evaluation, and extracted text.
- `GET /api/candidates/{id}/resume`: Fetches the raw text extracted from the candidate's resume.
- `DELETE /api/candidates/{id}`: Deletes an individual record from SQLite and disk.
- `DELETE /api/candidates`: Clears all candidate records from SQLite and cleans up uploaded files.
- `GET /docs`: Interactive Swagger UI for live testing.

---

## 5. Local Setup & Execution Guide

### Prerequisites
- Node.js (v18+)
- Python (v3.10+)

### 1. Start the Backend
```bash
cd backend
# Activate virtual environment
.\.venv\Scripts\activate   # Windows
# or source .venv/bin/activate # Mac/Linux

# Run FastAPI server
python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```
*Backend runs on `http://localhost:8000` (API Docs: `http://localhost:8000/docs`)*

### 2. Start the Frontend
```bash
# In the root project directory (ProofHire-UI-React)
npm start
```
*Frontend runs on `http://localhost:3005`*

---

## 6. Phase 3 – AI Evaluation Agent ✅ Completed

| Feature | Status | Details |
|---|:---:|---|
| **Requirement checklist** | ✅ | LLM turns the JD into 4-10 must-have / nice-to-have requirements, once per job, shared by all candidates |
| **LLM evaluation** | ✅ | `backend/ai_agent.py` – Claude (tool use) or Gemini (JSON schema), Pydantic-validated, one repair retry |
| **Evidence verification** | ✅ | Every quote is checked against the resume text; unverifiable claims are downgraded and hidden |
| **Deterministic scoring** | ✅ | full 1 / partial ½ / missing 0, must-haves ×2 → fit score + band + "must-haves met" |
| **Bias & injection guard** | ✅ | Protected attributes excluded; instructions inside resumes ignored |
| **Fallbacks** | ✅ | Retries with backoff on 429/5xx; offline keyword matching if the LLM is unavailable |
| **Persistence** | ✅ | `jobs` table + stored evaluation JSON; old databases auto-migrate; GETs never call the LLM |
| **Re-evaluation** | ✅ | `POST /api/candidates/{id}/evaluate`, `POST /api/candidates/evaluate-all` |
| **Frontend** | ✅ | JD sent with uploads, AI engine status, score breakdown, evidence + reasoning, Re-run buttons, no placeholder data |
| **Demo kit** | ✅ | `backend/demo_resumes/` (6 fictional resumes incl. a prompt-injection test) + `DEMO_SCRIPT.md` |

### Configuration (`backend/.env`)
`LLM_PROVIDER` (auto | anthropic | gemini | heuristic), `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `LLM_MODEL`,
`LLM_CONCURRENCY`, `LLM_TIMEOUT_SECONDS`, `LLM_MAX_RETRIES`, `MAX_UPLOAD_MB`.

## 7. Possible Next Steps
- Background job queue for large batches (progress per resume instead of one long request).
- Recruiter overrides: accept/reject a requirement status and keep an audit trail.
- Multiple saved jobs with a job picker on the Candidates screen.
- Evaluate scoring consistency on a labelled set of resumes.
