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

It also copies schemas/generated/shared.ts, the lists of states, codes and permissions, to src/shared.ts.

Edit a contract in SYNWAVE-CORE, never in the copy. schemas/SOURCE.json records the digest of each copy, and of the OpenAPI file schemas/synwave-server.yaml,
which tests/openapi.test.ts compares with the routes the server answers, and of the AsyncAPI file schemas/synwave-server-async.yaml, which
tests/asyncapi.test.ts compares with the WebSocket and the MQTT topics.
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
# The OpenAPI file and the AsyncAPI file, both in openapi/ of SYNWAVE-CORE; the copies sit in schemas/, where their relative references still resolve.
API_NAMES = ("synwave-server.yaml", "synwave-server-async.yaml")
API_SOURCE = Path("openapi")  # inside SYNWAVE-CORE
# Generated code of SYNWAVE-CORE (inside schemas/generated/) -> where its copy sits here.
CODE = {"shared.ts": "src/shared.ts"}


def contracts(folder: Path) -> dict[str, str]:
    """relative name -> text, with the line endings normalised."""
    return {path.relative_to(folder).as_posix(): path.read_text(encoding="utf-8").replace("\r\n", "\n")
            for path in sorted(folder.rglob("*.json")) if path.name != RECORD.name}


def digests(files: dict[str, str]) -> dict[str, str]:
    return {name: hashlib.sha256(text.encode("utf-8")).hexdigest() for name, text in files.items()}


def text_digest(path: Path) -> str | None:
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
        recorded_api = json.loads(RECORD.read_text(encoding="utf-8")).get("openapi", {})
        differs.extend(name for name in API_NAMES if recorded_api.get(name) != text_digest(COPY / name))
        recorded_code = json.loads(RECORD.read_text(encoding="utf-8")).get("generated", {})
        differs.extend(target for name, target in CODE.items() if recorded_code.get(name) != text_digest(ROOT / target))
    else:
        source = options.core / "schemas"
        if not source.is_dir():
            print(f"CONTRACTS=FAIL no schemas in {options.core}", file=sys.stderr)
            return 1
        wanted, current = contracts(source), contracts(COPY)
        differs = sorted(name for name in set(wanted) | set(current) if wanted.get(name) != current.get(name))
        wanted_api = {name: text_digest(options.core / API_SOURCE / name) for name in API_NAMES}
        for name, digest in wanted_api.items():
            if digest is None:
                print(f"CONTRACTS=FAIL no {(API_SOURCE / name).as_posix()} in {options.core}", file=sys.stderr)
                return 1
        differs.extend(name for name in API_NAMES if wanted_api[name] != text_digest(COPY / name))
        wanted_code = {name: text_digest(source / "generated" / name) for name in CODE}
        for name, digest in wanted_code.items():
            if digest is None:
                print(f"CONTRACTS=FAIL no schemas/generated/{name} in {options.core}", file=sys.stderr)
                return 1
        differs.extend(target for name, target in CODE.items() if wanted_code[name] != text_digest(ROOT / target))
        if not options.check:
            for name in differs:
                if name in API_NAMES or name in CODE.values():
                    continue
                if name in wanted:
                    (COPY / name).parent.mkdir(parents=True, exist_ok=True)
                    (COPY / name).write_text(wanted[name], encoding="utf-8", newline="\n")
                else:
                    print(f"CONTRACTS note: {name} is not in SYNWAVE-CORE any more; remove it by hand", file=sys.stderr)
            for name in API_NAMES:
                text = (options.core / API_SOURCE / name).read_text(encoding="utf-8").replace("\r\n", "\n")
                (COPY / name).write_text(text, encoding="utf-8", newline="\n")
            for name, target in CODE.items():
                text = (source / "generated" / name).read_text(encoding="utf-8").replace("\r\n", "\n")
                (ROOT / target).write_text(text, encoding="utf-8", newline="\n")
            record = {"source": "SYNWAVE-CORE", "sha256": digests(wanted), "openapi": wanted_api, "generated": wanted_code}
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
