// =============================================================================
// SYNWAVE - src/database.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The database of the data folder (SQLite, the one Node.js carries). Its schema
// goes forward one step for each version, each in a transaction, after a copy of
// the file. A damaged file is kept aside; one written by a newer version is left
// as it is.
import { chmodSync, existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DATABASE_FILE = "synwave.db";

export type Migration = (db: DatabaseSync) => void;

/** One step for each schema version, the first one first. A step is never changed once released: a new one is added. */
export const MIGRATIONS: Migration[] = [
  (db) => {
    db.exec(`
      CREATE TABLE schema_info (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, software TEXT NOT NULL);
      CREATE TABLE audit (n INTEGER PRIMARY KEY AUTOINCREMENT, utc TEXT NOT NULL, action TEXT NOT NULL, hash TEXT, line TEXT NOT NULL);
      CREATE INDEX audit_utc ON audit (utc);
      CREATE INDEX audit_hash ON audit (hash);
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  },
];

export interface Opened {
  /** null when the database cannot be used; nothing was lost, and nothing is written to it. */
  db: DatabaseSync | null;
  /** There was a file that was not understood: it is kept aside and a new one was started. */
  damaged: boolean;
  /** There was no database before this start. */
  created: boolean;
}

const versionOf = (db: DatabaseSync) => Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);

/** Runs a group of writes as one. */
export function atomically(db: DatabaseSync, run: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    run();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function connect(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    const check = db.prepare("PRAGMA quick_check").get() as { quick_check: string };
    if (check.quick_check !== "ok") throw new Error("the database is damaged");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db: DatabaseSync, path: string, steps: Migration[], stamp: Date, software: string): void {
  const from = versionOf(db);
  if (from === steps.length) return;
  if (from > 0) {
    const copy = `${path}.before-v${steps.length}`;
    rmSync(copy, { force: true });
    db.prepare("VACUUM INTO ?").run(copy);
    chmodSync(copy, 0o600);
  }
  for (let version = from; version < steps.length; version += 1) {
    atomically(db, () => {
      (steps[version] as Migration)(db);
      db.prepare("INSERT INTO schema_info (version, applied_at, software) VALUES (?, ?, ?)").run(version + 1, stamp.toISOString(), software);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
}

/** It never throws: a server whose database fails still has to start, to say so and to take the RF off. */
export function openDatabase(folder: string, stamp: Date, software: string, steps: Migration[] = MIGRATIONS): Opened {
  const path = join(folder, DATABASE_FILE);
  const created = !existsSync(path);
  let damaged = false;
  let db = null as DatabaseSync | null;
  try {
    try {
      db = connect(path);
    } catch (error) {
      // Busy or out of reach is not damage: the file stays where it is.
      const code = (error as { errcode?: number }).errcode;
      if (created || (code !== undefined && code !== 11 && code !== 26)) throw error;
      console.error("the database cannot be used, it is kept aside:", (error as Error).message);
      for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(path + suffix)) renameSync(path + suffix, `${path}.bad-${stamp.getTime()}${suffix}`);
      }
      damaged = true;
      db = connect(path);
    }
    if (versionOf(db) > steps.length) throw new Error("the database was written by a newer version");
    chmodSync(path, 0o600);
    // Every line of the audit is on the disk before the answer leaves.
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 2000");
    migrate(db, path, steps, stamp, software);
    return { db, damaged, created };
  } catch (error) {
    console.error("the database cannot be used:", (error as Error).message);
    db?.close();
    return { db: null, damaged, created };
  }
}
