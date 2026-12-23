# 🚀 ProofHire – Run Book (How to Start the Project)

> Quick reference for running the full-stack ProofHire app (FastAPI backend + React frontend).

---

## Prerequisites (one-time setup)

- **Python 3.10–3.12** installed
- **Node.js 18+** installed
- Install backend deps:
  ```powershell
  cd backend
  .\.venv\Scripts\python.exe -m pip install -r requirements.txt
  ```
- Install frontend deps:
  ```powershell
  npm install
  ```

---

## Step 1 — Start the Backend (Terminal A)

```powershell
cd d:\work\ProofHire-UI-React\ProofHire-HRSolution\backend
.\.venv\Scripts\Activate.ps1
python -m uvicorn main:app --host 0.0.0.0 --port 8003 --reload
```

✅ Wait for: `INFO: Application startup complete.`

---

## Step 2 — Start the Frontend (Terminal B)

```powershell
cd d:\work\ProofHire-UI-React\ProofHire-HRSolution
npm start
```

---

## Step 3 — Open the App

| What | URL |
|------|-----|
| Frontend UI | http://localhost:3008 |
| Backend API docs | http://localhost:8003/docs |
| Backend health check | http://localhost:8003/api/llm/status |

---

## 🛙 Common Fixes

**Backend won't start:**
- `ModuleNotFoundError: No module named 'X'` → `pip install X`
- `Port 8003 already in use` → `Get-NetTCPConnection -LocalPort 8003 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`

**Frontend can't reach backend:**
- The backend must be running first. Start Terminal A before Terminal B.

**Want real AI scoring (not keyword mode):**
- Create `backend/.env` from `.env.example` and add one key (`ANTHROPIC_API_KEY` or `GEMINI_API_KEY`).

---

## 📌 Code-change Recovery

If you edit `backend/database.py` and the backend crashes with a `SyntaxError`, restore it:

```powershell
cd d:\work\ProofHire-UI-React\ProofHire-HRSolution
git checkout -- backend/database.py
```

---

_Last updated: 2026-12-23_
