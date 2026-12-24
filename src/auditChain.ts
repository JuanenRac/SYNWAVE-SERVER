// =============================================================================
// SYNWAVE - src/auditChain.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The hash chain of the audit: each entry carries the hash of the one before and
// its own, so that a changed, removed or moved line can be found. It detects, it
// does not prevent, and it stops nothing: whoever can write the whole file can
// also seal it again.
import { createHash, createPublicKey, randomUUID, sign, type KeyObject } from "node:crypto";
import type { AuditEntry } from "./system.ts";

function canonical(value: Record<string, unknown>): string {
  return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${JSON.stringify(value[key])}`).join(",")}}`;
}

function hashOf(entry: AuditEntry): string {
  const { hash: _own, ...content } = entry;
  return createHash("sha256").update(String(entry.prev_hash)).update(canonical(content)).digest("hex");
}

/** The entry chained after `last`; the first of a chain starts from a value made up once. */
export function seal(entry: AuditEntry, last: AuditEntry | undefined): AuditEntry {
  const { prev_hash: _previous, hash: _own, ...content } = entry;
  const sealed: AuditEntry = { ...content, prev_hash: last?.hash ?? createHash("sha256").update(randomUUID()).digest("hex") };
  sealed.hash = hashOf(sealed);
  return sealed;
}

export interface AuditCheck {
  intact: boolean;
  entries: number;
  unsealed: number;
  broken_at: number | null;
  head: string | null;
}

/**
 * Walks the entries, oldest first. Only entries from before the chain may lack a hash, and only at the start. With an
 * `anchor`, the first sealed entry has to follow that hash.
 */
export function verifyChain(entries: Iterable<AuditEntry>, anchor?: string): AuditCheck {
  let unsealed = 0;
  let brokenAt: number | null = null;
  let previous: string | undefined;
  let head: string | null = null;
  let index = 0;
  for (const entry of entries) {
    head = entry.hash ?? null;
    if (brokenAt === null) {
      if (entry.hash === undefined && previous === undefined) {
        unsealed += 1;
      } else {
        // Without an anchor the oldest sealed entry kept may follow one that was dropped as the trail filled.
        const expected = previous ?? anchor;
        if (entry.hash !== hashOf(entry) || (expected !== undefined && entry.prev_hash !== expected)) brokenAt = index;
        else previous = entry.hash;
      }
    }
    index += 1;
  }
  return { intact: brokenAt === null, entries: index, unsealed, broken_at: brokenAt, head };
}

/** The entries as a file of one JSON for each line, with what is needed to check it elsewhere. Unsigned without a key. */
export function exportTrail(entries: AuditEntry[], key: KeyObject | null) {
  const jsonl = entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
  const bytes = Buffer.from(jsonl, "utf8");
  return {
    format: "jsonl" as const,
    jsonl,
    entries: entries.length,
    head: entries.at(-1)?.hash ?? null,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    signature: key === null ? null : sign(null, bytes, key).toString("base64"),
    public_key: key === null ? null : createPublicKey(key).export({ type: "spki", format: "pem" }).toString(),
  };
}
