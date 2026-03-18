#!/usr/bin/env bash
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SKILL_DIR"

echo "=== Browser Debugging Skill Setup ==="

# 1. Install npm dependencies if needed
if [ ! -d "$SKILL_DIR/node_modules" ]; then
  echo "Installing npm dependencies..."
  npm install
else
  echo "npm dependencies already installed."
fi

# 2. Install Chromium (idempotent -- playwright skips if already present)
echo "Ensuring Chromium is installed..."
npx playwright install chromium

# 3. Create runtime directory
RUNTIME_DIR="${TMPDIR:-/tmp}/browser-debug"
mkdir -p "$RUNTIME_DIR"
echo "Runtime directory: $RUNTIME_DIR"

# 4. Check for vision agent configuration
VISION_AGENT="$HOME/.config/opencode/agents/vision.md"
if [ ! -f "$VISION_AGENT" ]; then
  echo ""
  echo "WARNING: Vision subagent not configured."
  echo "Copy the agent definition from references/vision-agent.md to:"
  echo "  $VISION_AGENT"
  echo "See references/vision-agent.md for details."
fi

echo ""
echo "Setup complete. Start a session with:"
echo "  cd $SKILL_DIR && npx tsx server.ts --context <id>"
