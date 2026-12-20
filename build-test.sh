#!/usr/bin/env bash
# SYNWAVE-SERVER. Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>. GPL-3.0-or-later.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
