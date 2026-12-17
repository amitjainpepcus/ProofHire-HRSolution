#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

echo "========================================================"
echo "         Starting ProofHire (Frontend + Backend)"
echo "========================================================"
echo ""

# 1. Backend: Python virtual environment + dependencies
echo "[1/4] Checking Backend Python Environment..."
cd backend
if [ ! -f ".venv/bin/python" ]; then
    echo "[*] Creating virtual environment (.venv)..."
    python3 -m venv .venv
    ./.venv/bin/pip install --upgrade pip
fi
echo "[*] Installing / updating backend dependencies..."
./.venv/bin/pip install -q -r requirements.txt

# 2. LLM configuration
echo ""
echo "[2/4] Checking AI configuration (backend/.env)..."
if [ ! -f ".env" ]; then
    cp .env.example .env
    echo "[!] Created backend/.env from .env.example."
    echo "[!] Add ANTHROPIC_API_KEY or GEMINI_API_KEY to backend/.env for real AI evaluation."
    echo "[!] Without a key ProofHire runs in offline keyword-matching mode."
else
    echo "[OK] backend/.env found."
fi
[ -d demo_resumes ] || ./.venv/bin/python generate_demo_resumes.py > /dev/null

echo "[*] Starting FastAPI Backend on port 8003..."
./.venv/bin/python -m uvicorn main:app --host 0.0.0.0 --port 8003 --reload &
BACKEND_PID=$!
cd ..

# 3. Frontend dependencies
echo ""
echo "[3/4] Checking Frontend Dependencies..."
if [ ! -d "node_modules" ]; then
    echo "[*] Installing node_modules via npm install..."
    npm install
else
    echo "[OK] Frontend node_modules found."
fi

trap "echo 'Stopping servers...'; kill $BACKEND_PID 2>/dev/null; exit" SIGINT SIGTERM EXIT

# 4. Launch frontend
echo ""
echo "========================================================"
echo " ProofHire is launching!"
echo " - Frontend App: http://localhost:3008"
echo " - Backend API:  http://localhost:8003  (Docs: /docs)"
echo " - AI status:    http://localhost:8003/api/llm/status"
echo " - Demo resumes: backend/demo_resumes/"
echo "========================================================"
echo ""
npm start
