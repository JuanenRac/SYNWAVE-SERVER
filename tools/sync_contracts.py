#!/usr/bin/env python3
# =============================================================================
# SYNWAVE - tools/sync_contracts.py
# Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
# GPL-3.0-or-later - see LICENSE
# =============================================================================
"""Keeps schemas/ equal to the contracts of SYNWAVE-CORE, which is the reference.

    python tools/sync_contracts.py            # copies them from SYNWAVE-CORE, next to this repository
    python tools/sync_contracts.py --check    # exit 1 when a copy differs from SYNWAVE-CORE
    python tools/sync_contracts.py --verify   # exit 1 when a copy was edited here (needs no SYNWAVE-CORE)

Edit a contract in SYNWAVE-CORE, never in the copy. schemas/SOURCE.json records the digest of each copy, and of the OpenAPI file schemas/synwave-server.yaml,
which tests/openapi.test.ts compares with the routes the server answers.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COPY = ROOT / "schemas"
RECORD = COPY / "SOURCE.json"
OPENAPI_NAME = "synwave-server.yaml"
OPENAPI_SOURCE = Path("openapi") / OPENAPI_NAME  # inside SYNWAVE-CORE
OPENAPI_COPY = COPY / OPENAPI_NAME  # relative references to the schemas still resolve from here


def contracts(folder: Path) -> dict[str, str]:
    """relative name -> text, with the line endings normalised."""
    return {path.relative_to(folder).as_posix(): path.read_text(encoding="utf-8").replace("\r\n", "\n")
            for path in sorted(folder.rglob("*.json")) if path.name != RECORD.name}


def digests(files: dict[str, str]) -> dict[str, str]:
    return {name: hashlib.sha256(text.encode("utf-8")).hexdigest() for name, text in files.items()}


def openapi_digest(path: Path) -> str | None:
    if not path.is_file():
        return None
    return hashlib.sha256(path.read_text(encoding="utf-8").replace("\r\n", "\n").encode("utf-8")).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--check", action="store_true")
    group.add_argument("--verify", action="store_true")
    parser.add_argument("--core", type=Path, default=ROOT.parent / "SYNWAVE-CORE")
    options = parser.parse_args()

    if options.verify:
        recorded = json.loads(RECORD.read_text(encoding="utf-8"))["sha256"]
        current = digests(contracts(COPY))
        differs = sorted(name for name in set(recorded) | set(current) if recorded.get(name) != current.get(name))
        recorded_api = json.loads(RECORD.read_text(encoding="utf-8")).get("openapi", {}).get(OPENAPI_NAME)
        if recorded_api != openapi_digest(OPENAPI_COPY):
            differs.append(OPENAPI_NAME)
    else:
        source = options.core / "schemas"
        if not source.is_dir():
            print(f"CONTRACTS=FAIL no schemas in {options.core}", file=sys.stderr)
            return 1
        wanted, current = contracts(source), contracts(COPY)
        differs = sorted(name for name in set(wanted) | set(current) if wanted.get(name) != current.get(name))
        wanted_api = openapi_digest(options.core / OPENAPI_SOURCE)
        if wanted_api is None:
            print(f"CONTRACTS=FAIL no {OPENAPI_SOURCE.as_posix()} in {options.core}", file=sys.stderr)
            return 1
        if wanted_api != openapi_digest(OPENAPI_COPY):
            differs.append(OPENAPI_NAME)
        if not options.check:
            for name in differs:
                if name == OPENAPI_NAME:
                    continue
                if name in wanted:
                    (COPY / name).parent.mkdir(parents=True, exist_ok=True)
                    (COPY / name).write_text(wanted[name], encoding="utf-8", newline="\n")
                else:
                    print(f"CONTRACTS note: {name} is not in SYNWAVE-CORE any more; remove it by hand", file=sys.stderr)
            text = (options.core / OPENAPI_SOURCE).read_text(encoding="utf-8").replace("\r\n", "\n")
            OPENAPI_COPY.write_text(text, encoding="utf-8", newline="\n")
            record = {"source": "SYNWAVE-CORE", "sha256": digests(wanted), "openapi": {OPENAPI_NAME: wanted_api}}
            RECORD.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8", newline="\n")
            print(f"CONTRACTS=PASS copied={len(differs)}")
            return 0

    if differs:
        print(f"CONTRACTS=FAIL differs: {', '.join(differs)}", file=sys.stderr)
        return 1
    print(f"CONTRACTS=PASS files={len(current)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
