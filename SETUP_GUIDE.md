# 🛠 ProofHire – Complete Project Setup Guide

Welcome to **ProofHire**! This guide provides a complete, step-by-step walkthrough to set up, run, and test the full-stack application (FastAPI Python Backend + SQLite Database + React Frontend) on your local machine.

---

## ⚡ Fastest Way: One-Click Launcher

```bash
start.bat        # Windows
./start.sh       # macOS / Linux
```

It creates the Python virtual environment, installs/updates backend and frontend dependencies,
creates `backend/.env` from `.env.example`, starts the backend (port 8000) and the frontend (port 3005).
The manual steps below do the same thing by hand.

---

## 📋 System Prerequisites

Before starting, ensure your system has the following installed:

| Tool | Recommended Version | Check Command |
|---|---|---|
| **Node.js** | v18.0.0 or higher | `node -v` |
| **npm** | v9.0.0 or higher | `npm -v` |
| **Python** | v3.10 to v3.12 | `python --version` |
| **Git** | Any recent version | `git --version` |

---

## 📁 Repository Structure Overview

```
ProofHire-UI-React/
├── backend/                        # Python FastAPI Backend
│   ├── main.py                     # API routes & CORS configuration
│   ├── ai_agent.py                 # Phase 3 AI evaluation agent (Claude / Gemini / fallback)
│   ├── database.py                 # SQLite tables, queries & auto-migration
│   ├── resume_parser.py            # PDF & DOCX text extraction engine
│   ├── requirements.txt            # Python dependencies
│   ├── .env.example                # AI provider settings template -> copy to .env
│   ├── proofhire.db                # SQLite database (auto-generated)
│   ├── uploads/                    # Directory for uploaded resume files
│   ├── demo_resumes/               # 6 fictional demo resumes (strong -> low fit)
│   └── test_samples/               # Sample PDF & DOCX test files
├── src/                            # React 18 Frontend
│   ├── App.jsx                     # Top-level screen coordinator & state
│   ├── services/
│   │   └── api.js                  # Frontend-to-backend API client
│   └── components/
│       ├── Sidebar.jsx             # Navigation sidebar
│       ├── ResumeUploadScreen.jsx  # Resume upload & Job Description input
│       ├── CandidateListScreen.jsx # Candidate rankings & AI fit table
│       ├── CandidateProfileScreen.jsx # Detailed candidate profile & evidence
│       └── CandidateComparisonScreen.jsx # Side-by-side comparison
├── package.json                    # Frontend dependencies
└── SETUP_GUIDE.md                  # This setup guide
```

---

## ⚙️ Step 1: Backend Setup (Python & FastAPI)

The backend runs on **FastAPI** with **SQLite** for persistence and **PyMuPDF / python-docx** for text extraction.

### 1.1 Open a terminal and navigate to the backend folder:
```bash
cd ProofHire-UI-React/backend
```

### 1.2 Create and activate a Python Virtual Environment

**On Windows (PowerShell):**
```powershell
# Create virtual environment named .venv
python -m venv .venv

# Activate the virtual environment
.\.venv\Scripts\Activate.ps1
```
*(If you encounter execution policy restrictions in PowerShell, run: `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`)*

**On macOS / Linux:**
```bash
python3 -m venv .venv
source .venv/bin/activate
```

### 1.3 Install Backend Dependencies
```bash
pip install -r requirements.txt
```

> **Included Packages:**
> - `fastapi`, `uvicorn[standard]`, `python-multipart` – API server and file uploads
> - `pymupdf`, `python-docx` – PDF / Word text extraction
> - `pydantic`, `python-dotenv` – LLM output validation and `.env` loading
> - `anthropic`, `google-genai` – Claude and Gemini SDKs (only the selected one is used)

### 1.3b Configure the AI provider
```bash
# Windows: copy .env.example .env      macOS/Linux:
cp .env.example .env
```
Edit `backend/.env` and set **one** key:

| Provider | Variable | Where to get it | Default model |
|---|---|---|---|
| Claude | `ANTHROPIC_API_KEY` | console.anthropic.com (billed separately from a claude.ai chat plan; Max/Team plans include monthly API credits) | `claude-sonnet-5-5` |
| Gemini | `GEMINI_API_KEY` | aistudio.google.com/apikey (free tier) | `gemini-flash-latest` |

`LLM_PROVIDER=auto` picks Claude if its key is set, else Gemini, else offline keyword matching.
Override the model with `LLM_MODEL=...`. Never commit `backend/.env` (it is in `.gitignore`).

### 1.4 Start the FastAPI Server
```bash
python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

You should see:
```text
INFO:     Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)
[Database] SQLite database initialized at: .../backend/proofhire.db
[ProofHire] Backend started. Uploads directory: .../backend/uploads
[ProofHire] AI provider: anthropic | model: claude-sonnet-5-5 | key configured: True
INFO:     Application startup complete.
```
An older `proofhire.db` is upgraded automatically (`[Database] Migrated: ...` lines).
Candidates uploaded before Phase 3 show **Not Evaluated** until you click **Re-run AI Evaluation**.

### 1.5 Verify Backend Health
- Open your browser and go to: **[http://localhost:8000](http://localhost:8000)**
  - Expected JSON: `{"status": "online", "service": "ProofHire Backend API", ...}`
- Open the interactive Swagger API documentation: **[http://localhost:8000/docs](http://localhost:8000/docs)**
- Check the AI engine: **[http://localhost:8000/api/llm/status](http://localhost:8000/api/llm/status)** → `"api_key_configured": true`
- Optional smoke test (server running): `python test_api.py`

---

## 💻 Step 2: Frontend Setup (React 18)

The frontend communicates with the FastAPI backend at `http://localhost:8000`.

### 2.1 Open a new terminal in the project root:
```bash
cd ProofHire-UI-React
```

### 2.2 Install Frontend Packages
```bash
npm install
```

### 2.3 Configure Environment Variables (Optional)
Check the `.env` file in the project root:
```env
PORT=3005
BROWSER=none
REACT_APP_API_URL=http://localhost:8000
```

### 2.4 Start the React App
```bash
npm start
```
Open **[http://localhost:3005](http://localhost:3005)** (the browser is not opened automatically because `BROWSER=none`).

---

## 🧪 Step 3: End-to-End Verification

Follow this simple flow to ensure everything is working properly:

1. **Upload Resumes**:
   - Go to the **Resume Screening** tab.
   - Enter a Target Job Description or keep the default role.
   - Drag and drop resumes (PDF or DOCX). Use the 6 files in `backend/demo_resumes/` (recreate them with `python generate_demo_resumes.py`).
   - Click **"Analyze Resumes with ProofHire AI"**.
2. **Review Candidate Rankings**:
   - The app will automatically redirect to the **Candidates** tab.
   - Check the **AI Fit Score**, "Must-haves x/y", **Fit Band** badge, and key extracted skills.
   - Change the job description on the upload screen and click **Re-run AI Evaluation** to re-score everyone.
3. **Deep Dive into Profile**:
   - Click any candidate's name to view their **Candidate Profile Screen**.
   - Check each requirement's evidence quote (✓ found in resume text), reasoning, and the "How this score was produced" box.
4. **Side-by-Side Comparison**:
   - Select 2 candidates using the checkboxes on the list screen.
   - Click **"Compare Selected (2/2)"** to see their head-to-head comparison.
5. **Delete & Clear Data**:
   - Delete a single candidate using the **Trash icon** in the candidate row.
   - Click **"Clear All Data"** to wipe all records from the SQLite database and start fresh.

---

## 🚨 Troubleshooting & Common Pitfalls

### 1. Windows: `Python was not found...`
- **Issue**: Windows redirects `python` to the Microsoft Store alias.
- **Solution**: Explicitly use the virtual environment executable:
  ```powershell
  & ".\backend\.venv\Scripts\python.exe" -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload
  ```

### 2. `python-multipart` error when uploading files
- **Issue**: `RuntimeError: Form data requires "python-multipart" to be installed.`
- **Solution**:
  ```bash
  pip install python-multipart
  ```

### 3. Port 8000 or 3000 is already in use
- **Backend**: You can run the backend on a different port:
  ```bash
  python -m uvicorn main:app --host 0.0.0.0 --port 8001 --reload
  ```
  *(Remember to update `REACT_APP_API_BASE_URL` in `.env` or `src/services/api.js` to match)*
- **Frontend**: Create or edit `.env` in the root:
  ```env
  PORT=3001
  ```

### 4. CORS Errors in the Browser Console
- If your frontend runs on a non-standard port (e.g. `http://localhost:3001`), add it to `ALLOWED_ORIGINS` inside `backend/main.py`:
  ```python
  ALLOWED_ORIGINS = [
      "http://localhost:3000",
      "http://localhost:3001",
      "http://localhost:3005",
      "http://localhost:5173"
  ]
  ```

### 5. Scores show "keyword mode" / "Offline keyword matching"
- The LLM was not used: no key, an invalid key, rate limit, or network problem. The error is shown on the
  candidate's profile. Fix `backend/.env`, restart the backend, then click **Re-run AI Evaluation**.
- Gemini free tier rate limits: set `LLM_CONCURRENCY=1` in `backend/.env`.

### 6. `npm ci` fails with "lock file ... not in sync"
- Use `npm install` (the start scripts do).

---

## 🚀 Quick Run Cheat Sheet

**Terminal 1 (Backend):**
```bash
cd ProofHire-UI-React/backend
.\.venv\Scripts\activate
python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

**Terminal 2 (Frontend):**
```bash
cd ProofHire-UI-React
npm start
```
Then open http://localhost:3005
