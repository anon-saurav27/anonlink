#!/usr/bin/env sh
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18+ is required to run AnonLink."
  exit 1
fi
if command -v open >/dev/null 2>&1; then
  (sleep 1 && open "http://localhost:8787") &
elif command -v xdg-open >/dev/null 2>&1; then
  (sleep 1 && xdg-open "http://localhost:8787") &
fi
exec node server/server.js
