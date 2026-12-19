#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
