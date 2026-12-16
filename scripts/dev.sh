#!/usr/bin/env bash
# Starts the AI service, backend API (with embedded worker) and the Vite dev
# server in one terminal. Ctrl+C stops all three. MongoDB and Redis must
# already be running (natively or via `docker compose up -d`).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ ! -f backend/.env ]; then echo "backend/.env missing: copy .env.example and set JWT_SECRET"; exit 1; fi
if [ ! -d ai-service/.venv ]; then echo "ai-service/.venv missing: see README (AI service setup)"; exit 1; fi

trap 'kill 0' EXIT INT TERM

( cd ai-service && exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "${AI_PORT:-8001}" ) &
( cd backend && exec npm run dev ) &
( cd frontend && exec npm run dev ) &

echo "AI service: http://127.0.0.1:${AI_PORT:-8001}/health"
echo "API:        http://127.0.0.1:4000/api/v1/meta/health"
echo "Frontend:   http://localhost:5173"
wait
