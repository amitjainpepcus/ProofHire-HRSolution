# ProofHire – AI Resume-to-Job Fit Explainer

> An explainable, AI-driven resume screening platform for recruiters. An LLM evaluates every resume against the same requirement checklist built from the job description, cites **verbatim evidence that is checked against the resume text**, highlights strengths and gaps, and supports side-by-side comparison without declaring an automatic winner.

---

## 🛠 Tech Stack

- **Frontend**: React 18, JavaScript, Tailwind CSS v3, Lucide React icons
- **Backend**: Python 3.10–3.12, FastAPI, Uvicorn
- **AI Evaluation Agent**: Claude (Anthropic API) or Gemini (Google AI Studio), with an offline keyword-matching fallback
- **Database**: SQLite (`backend/proofhire.db`) – candidates, jobs, stored evaluations
- **Text Parsers**: PyMuPDF (PDF) and python-docx (DOCX)

---

## 🚀 Quick Start

**One command** (installs everything on first run):

```bash
start.bat        # Windows
./start.sh       # macOS / Linux
```

Then open **http://localhost:3008**.

**Add an AI key** (otherwise ProofHire runs in offline keyword mode):

1. Copy `backend/.env.example` to `backend/.env` (the start script does this for you).
2. Put **one** key in it: `ANTHROPIC_API_KEY=...` (from console.anthropic.com) or `GEMINI_API_KEY=...` (free tier at aistudio.google.com/apikey).
3. Restart the backend and check **http://localhost:8003/api/llm/status** → `"api_key_configured": true`.

Sample resumes for the demo are in **`backend/demo_resumes/`**. See [DEMO_SCRIPT.md](./DEMO_SCRIPT.md) for a 3-minute walkthrough and [SETUP_GUIDE.md](./SETUP_GUIDE.md) for manual setup and troubleshooting.

---

## 🧠 How the AI evaluation works

```
Job description ──► LLM: requirement checklist (R1..Rn, must-have / nice-to-have)   ← once per job
Resume text ──────► LLM: status + verbatim quote + reasoning for every requirement  ← per candidate
                    │
                    ├─ Python: is each quote really in the resume? If not → downgrade + hide the quote
                    └─ Python: score = full 1 / partial ½ / missing 0, must-haves weighted ×2
```

- **Same checklist for every candidate** → requirement-by-requirement comparison is fair.
- **The score is computed, not guessed by the LLM** → reproducible, and explained as "must-haves met 5/6".
- **Bias guard**: the prompt excludes name, gender, age, nationality and similar attributes, and tells the model to ignore instructions hidden inside resumes (try `Jordan_Blake_Resume.pdf`).
- **Never breaks the demo**: rate limits, outages or invalid output fall back to keyword matching, clearly labelled in the UI.
- Evaluations are stored in SQLite; page loads never call the LLM.

---

## 🖥 The 4 Core Screens

1. **Resume Upload** (`ResumeUploadScreen.jsx`) – job title + description, drag-and-drop PDF/DOCX upload, live AI engine status, progress while the backend evaluates.
2. **Candidate List** (`CandidateListScreen.jsx`) – ranking table with fit score, "must-haves met", fit band (Strong / Good / Moderate / Low), search, filters, sorting, comparison selection, **Re-run AI Evaluation** (re-scores everyone against the current job description).
3. **Candidate Profile** (`CandidateProfileScreen.jsx`) – score breakdown, "how this score was produced", every requirement with must-have/nice-to-have tag, status, verified evidence quote and reasoning; work history, education, strengths, gaps, AI interview questions, raw extracted text.
4. **Candidate Comparison** (`CandidateComparisonScreen.jsx`) – side-by-side scores, requirement-by-requirement evidence (paired by requirement id), strengths, gaps, skill overlap, education and projects. No automatic winner.

---

## 🔌 API

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/resumes/upload` | `files` + `job_title` + `job_description` → parse, evaluate, store |
| GET | `/api/candidates` | All candidates with stored evaluations |
| GET | `/api/candidates/{id}` | Full candidate incl. resume text |
| GET | `/api/candidates/{id}/resume` | Raw extracted text |
| POST | `/api/candidates/{id}/evaluate` | Re-run AI evaluation for one candidate |
| POST | `/api/candidates/evaluate-all` | Re-run for all (optionally with a new job description) |
| GET | `/api/jobs/latest` | Last job description used |
| GET | `/api/llm/status` | Active provider/model, key configured? |
| DELETE | `/api/candidates/{id}` / `/api/candidates` | Delete one / all |

Interactive docs: http://localhost:8003/docs

---

## 📁 Project Structure

```
ProofHire-UI-React/
├── start.bat / start.sh          # One-click launchers
├── .env                          # Frontend: PORT=3008, REACT_APP_API_URL=http://localhost:8003
├── src/
│   ├── App.jsx                   # Screen coordinator, AI status, re-evaluation
│   ├── services/api.js           # Backend client (no invented placeholder data)
│   ├── components/               # Sidebar + the 4 screens
│   └── mock/candidatesData.js    # DEFAULT_JOB + fit-band styles
└── backend/
    ├── main.py                   # FastAPI routes
    ├── ai_agent.py               # Phase 3 LLM evaluation agent
    ├── database.py               # SQLite (auto-migrates older databases)
    ├── resume_parser.py          # PDF/DOCX text, name, email, phone
    ├── generate_demo_resumes.py  # Recreates backend/demo_resumes/
    ├── test_api.py               # Backend smoke test
    ├── .env.example              # AI provider settings template
    └── demo_resumes/             # 6 fictional resumes spanning the fit range
```
