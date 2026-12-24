// =============================================================================
// SYNWAVE - src/auditTrail.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The whole audit in the database: lines are added, never written again. Only
// age takes them away, oldest first, and that is written down as one more line.
// What the database does not take waits in memory and is written later.
import type { DatabaseSync } from "node:sqlite";
import { seal, verifyChain, type AuditCheck } from "./auditChain.ts";
import { atomically } from "./database.ts";
import type { AuditEntry } from "./system.ts";

/** Lines that wait for a database that does not take them; past this the oldest waiting one is dropped. */
export const WAITING_MAX = 1000;

const contentOf = ({ prev_hash: _previous, hash: _own, ...content }: AuditEntry) =>
  JSON.stringify(Object.fromEntries(Object.entries(content).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b))));

export class AuditTrail {
  private readonly db: DatabaseSync | null;
  private readonly waiting: AuditEntry[] = [];
  saveFailed: boolean;
  private closed = false;

  constructor(db: DatabaseSync | null) {
    this.db = db;
    this.saveFailed = db === null;
  }

  append(entry: AuditEntry): void {
    this.waiting.push(entry);
    if (this.waiting.length > WAITING_MAX) this.waiting.shift();
    this.flush();
  }

  /** Writes what waits, in order. */
  flush(): void {
    if (this.db === null || this.waiting.length === 0) return;
    try {
      atomically(this.db, () => {
        for (const entry of this.waiting) this.insert(entry);
      });
      this.waiting.length = 0;
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the audit cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }

  private insert(entry: AuditEntry): void {
    const db = this.db as DatabaseSync;
    db.prepare("INSERT INTO audit (utc, action, hash, line) VALUES (?, ?, ?, ?)")
      .run(entry.timestamp_utc, entry.action, entry.hash ?? null, JSON.stringify(entry));
    // Where the chain starts, so that the removal of its first lines shows too.
    if (entry.prev_hash !== undefined) db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('anchor', ?)").run(entry.prev_hash);
  }

  /** The newest lines, oldest first. */
  tail(count: number): AuditEntry[] {
    if (this.db === null) return [];
    const rows = this.db.prepare("SELECT line FROM audit ORDER BY n DESC LIMIT ?").all(count) as { line: string }[];
    const entries: AuditEntry[] = [];
    for (const { line } of rows.reverse()) {
      try {
        entries.push(JSON.parse(line) as AuditEntry);
      } catch {
        // A line that was damaged in place is reported by verify(), not shown.
      }
    }
    return entries;
  }

  private has(entry: AuditEntry): boolean {
    const rows = (this.db as DatabaseSync).prepare("SELECT line FROM audit WHERE utc = ?").all(entry.timestamp_utc) as { line: string }[];
    const content = contentOf(entry);
    return rows.some(({ line }) => {
      try {
        return contentOf(JSON.parse(line) as AuditEntry) === content;
      } catch {
        return false;
      }
    });
  }

  /**
   * Takes in the lines of another copy (the state file, a backup) that are not here yet. Into an empty trail, and when they
   * follow the newest line, they enter as they are; otherwise they are chained after it and an `audit.merge` line says so.
   */
  adopt(lines: AuditEntry[], stamp: string): void {
    this.flush();
    if (this.db === null || this.waiting.length > 0) return;
    const newest = this.tail(1)[0];
    const added = newest === undefined ? lines : lines.filter((line) => !this.has(line));
    if (added.length === 0) return;
    const follows = newest === undefined || (added[0]?.prev_hash === newest.hash && verifyChain([newest, ...added]).intact);
    atomically(this.db, () => {
      if (follows) {
        for (const line of added) this.insert(line);
        return;
      }
      let last = newest;
      const merge: AuditEntry = {
        timestamp_utc: stamp, actor: "server", role: "none", action: "audit.merge", target: "audit", outcome: "ACCEPTED",
        ...(newest.hash === undefined ? {} : { reason: `previous head ${newest.hash}` }),
      };
      for (const line of [...added, merge]) {
        last = seal(line, last);
        this.insert(last);
      }
    });
  }

  /**
   * Takes away the lines older than `before`, from the oldest one on and never among the newest `keep`. Returns how many
   * went and the hash of the last of them, or null when none did.
   */
  cut(before: string, keep: number): { lines: number; lastHash: string | null } | null {
    this.flush();
    if (this.db === null || this.waiting.length > 0) return null;
    const db = this.db;
    const young = db.prepare("SELECT MIN(n) AS n FROM audit WHERE utc >= ?").get(before) as { n: number | null };
    const kept = db.prepare("SELECT n FROM audit ORDER BY n DESC LIMIT 1 OFFSET ?").get(keep - 1) as { n: number } | undefined;
    if (kept === undefined) return null;
    const first = Math.min(kept.n, young.n ?? kept.n);
    const last = db.prepare("SELECT hash FROM audit WHERE n < ? ORDER BY n DESC LIMIT 1").get(first) as { hash: string | null } | undefined;
    if (last === undefined) return null;
    let lines = 0;
    atomically(db, () => {
      lines = Number(db.prepare("DELETE FROM audit WHERE n < ?").run(first).changes);
      if (last.hash !== null) db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('anchor', ?)").run(last.hash);
    });
    return { lines, lastHash: last.hash };
  }

  /** Walks the whole trail. */
  verify(): AuditCheck | null {
    if (this.db === null) return null;
    this.flush();
    const anchor = this.db.prepare("SELECT value FROM meta WHERE key = 'anchor'").get() as { value: string } | undefined;
    const rows = this.db.prepare("SELECT line FROM audit ORDER BY n").iterate() as Iterable<{ line: string }>;
    return verifyChain((function* () {
      for (const { line } of rows) {
        try {
          yield JSON.parse(line) as AuditEntry;
        } catch {
          // Stands for a line that is no longer JSON: it breaks the chain where it is.
          yield { hash: "" } as AuditEntry;
        }
      }
    })(), anchor?.value);
  }

  oldestTime(): string | null {
    const row = this.db?.prepare("SELECT utc FROM audit ORDER BY n LIMIT 1").get() as { utc: string } | undefined;
    return row?.utc ?? null;
  }

  /** How many lines of an action have a time from `from` up to, not including, `to`. */
  count(action: string, from: string, to: string): number {
    const row = this.db?.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = ? AND utc >= ? AND utc < ?").get(action, from, to) as { n: number } | undefined;
    return row?.n ?? 0;
  }

  get usable(): boolean {
    return this.db !== null;
  }

  close(): void {
    if (this.db === null || this.closed) return;
    this.flush();
    this.db.close();
    this.closed = true;
  }
}
