# Starts the AI service, backend API and frontend in three PowerShell windows.
# Run from the repo root:  powershell -ExecutionPolicy Bypass -File scripts\dev.ps1
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

if (-not (Test-Path "backend\.env")) { Write-Error "backend\.env missing: copy .env.example and set JWT_SECRET"; exit 1 }
if (-not (Test-Path "ai-service\.venv")) { Write-Error "ai-service\.venv missing: see README (AI service setup)"; exit 1 }

Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\ai-service'; .\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8001"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\backend'; npm run dev"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\frontend'; npm run dev"

Write-Host "AI service: http://127.0.0.1:8001/health"
Write-Host "API:        http://127.0.0.1:4000/api/v1/meta/health"
Write-Host "Frontend:   http://localhost:5173"
