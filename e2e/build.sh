#!/usr/bin/env bash
# Builds the server and a web app that talks to the server of this test run.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

export VITE_API_URL=http://localhost:${E2E_API_PORT:-3100}
export VITE_SOCKET_URL=$VITE_API_URL
pnpm --filter server build
pnpm --filter web exec vite build --outDir "../../e2e/dist/${E2E_WEB_PORT:-4173}" --emptyOutDir
