#!/usr/bin/env bash
# Same as dev.sh, but opens the frontend to the local network so a phone on the
# same Wi-Fi can use it. Uses its own port (5174, or MOBILE_PORT=...), so it can run
# next to dev.sh: an AI service or backend that is already up is reused.
# Ctrl+C stops what this script started. MongoDB and Redis must already be running.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
AI_PORT="${AI_PORT:-8001}"
MOBILE_PORT="${MOBILE_PORT:-5174}"

if [ ! -f backend/.env ]; then echo "backend/.env missing: copy .env.example and set JWT_SECRET"; exit 1; fi
if [ ! -d ai-service/.venv ]; then echo "ai-service/.venv missing: see README (AI service setup)"; exit 1; fi

# Looked up on every run, so changing Wi-Fi only needs a restart of this script.
ROUTE="$(ip -4 route get 1.1.1.1 2>/dev/null || true)"
IP="$(sed -n 's/.* src \([0-9.]*\).*/\1/p' <<<"$ROUTE")"
DEV="$(sed -n 's/.* dev \([^ ]*\).*/\1/p' <<<"$ROUTE")"
if [ -z "$IP" ]; then echo "No network found: connect to Wi-Fi first"; exit 1; fi
SUBNET="$(ip -4 route show dev "$DEV" scope link | awk '$1 ~ /\// && $1 !~ /^169\.254/ {print $1; exit}')"

in_use() { [ -n "$(ss -Hltn "sport = :$1")" ]; }

if in_use "$MOBILE_PORT"; then
  echo "Port $MOBILE_PORT is already in use. Try another: MOBILE_PORT=5175 ./scripts/mobile.sh"; exit 1
fi

trap 'trap - EXIT; trap "" INT TERM; kill 0' EXIT INT TERM

if in_use "$AI_PORT"; then echo "AI service already running on $AI_PORT, reusing it"
else ( cd ai-service && exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$AI_PORT" ) & fi
if in_use 4000; then echo "Backend already running on 4000, reusing it"
else ( cd backend && exec npm run dev ) & fi
( cd frontend && exec npm run dev -- --host 0.0.0.0 --port "$MOBILE_PORT" --strictPort ) &

echo
echo "On your phone (same Wi-Fi): http://$IP:$MOBILE_PORT"
echo "On this laptop:             http://localhost:$MOBILE_PORT"
echo "If the phone cannot connect, allow it through the firewall:"
echo "  sudo ufw allow from ${SUBNET:-$IP} to any port $MOBILE_PORT proto tcp"
echo
wait
