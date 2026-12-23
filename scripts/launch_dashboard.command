#!/bin/zsh
PROJECT_DIR="/Users/yangjack/.gemini/antigravity/scratch/tw_institutional_flow"
URL="http://127.0.0.1:8765"

if ! curl -fsS "${URL}/api/status" >/dev/null 2>&1; then
  nohup python3 "${PROJECT_DIR}/server.py" --port 8765 >"${PROJECT_DIR}/data/server.log" 2>&1 &
  for _ in {1..15}; do
    if curl -fsS "${URL}/api/status" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
  done
fi

open "${URL}"
