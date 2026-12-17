@echo off
TITLE ProofHire Full-Stack Launcher
echo ========================================================
echo          Starting ProofHire (Frontend + Backend)
echo ========================================================
echo.

REM 1. Backend: Python virtual environment + dependencies
echo [1/4] Checking Backend Python Environment...
cd backend
if not exist ".venv\Scripts\python.exe" (
    echo [*] Creating virtual environment (.venv)...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Python not found. Please install Python 3.10+ from python.org.
        pause
        exit /b 1
    )
    .\.venv\Scripts\python.exe -m pip install --upgrade pip
)
echo [*] Installing / updating backend dependencies...
.\.venv\Scripts\python.exe -m pip install -q -r requirements.txt
if errorlevel 1 (
    echo [ERROR] pip install failed. Check your internet connection.
    pause
    exit /b 1
)

REM 2. LLM configuration
echo.
echo [2/4] Checking AI configuration (backend\.env)...
if not exist ".env" (
    copy ".env.example" ".env" >nul
    echo [!] Created backend\.env from .env.example.
    echo [!] Add ANTHROPIC_API_KEY or GEMINI_API_KEY to backend\.env for real AI evaluation.
    echo [!] Without a key ProofHire runs in offline keyword-matching mode.
) else (
    echo [OK] backend\.env found.
)
if not exist "demo_resumes\" (
    .\.venv\Scripts\python.exe generate_demo_resumes.py >nul
)
cd ..

REM 3. Frontend dependencies
echo.
echo [3/4] Checking Frontend Dependencies...
if not exist "node_modules\" (
    echo [*] Installing node_modules via npm install...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install failed. Please install Node.js 18+ from nodejs.org.
        pause
        exit /b 1
    )
) else (
    echo [OK] Frontend node_modules found.
)

REM 4. Launch
echo.
echo [4/4] Launching Backend and Frontend servers...
start "ProofHire Backend (Port 8003)" cmd /k "cd backend && .\.venv\Scripts\python.exe -m uvicorn main:app --host 0.0.0.0 --port 8003 --reload"

echo.
echo ========================================================
echo  ProofHire is launching!
echo  - Frontend App: http://localhost:3008
echo  - Backend API:  http://localhost:8003  (Swagger: /docs)
echo  - AI status:    http://localhost:8003/api/llm/status
echo  - Demo resumes: backend\demo_resumes\
echo ========================================================
echo.
timeout /t 6 /nobreak >nul
start "" http://localhost:3008
call npm start

pause
