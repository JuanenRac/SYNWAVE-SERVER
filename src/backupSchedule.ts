// =============================================================================
// SYNWAVE - src/backupSchedule.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A backup made by itself into a folder that is already there (a mounted disk),
// read back after writing it. The passphrase comes from a file and is kept
// nowhere else: a backup on the folder is always encrypted.
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Accounts } from "./accounts.ts";
import { makeBackup, readBackup } from "./backup.ts";
import { writePrivate } from "./store.ts";
import type { System } from "./system.ts";

/** Only files with these names are counted and removed. */
const NAME = /^synwave-backup-(\d{8}T\d{6}Z)\.json$/;
const RETRY_MS = 3_600_000;

const stampOf = (time: number) => new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, "");
const timeOf = (stamp: string) => Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));

export type BackupError = "no_folder" | "no_passphrase" | "write_failed" | "unreadable";

export class BackupSchedule {
  private readonly system: System;
  private readonly accounts: Accounts;
  private lastAttempt: number | null = null;
  private error: BackupError | null = null;
  private running = false;

  constructor(system: System, accounts: Accounts) {
    this.system = system;
    this.accounts = accounts;
  }

  /** The backups of the folder, newest last; null when the folder is not there. */
  private files(): string[] | null {
    try {
      return readdirSync(this.system.config.backup.dir).filter((name) => NAME.test(name)).sort();
    } catch {
      return null;
    }
  }

  private lastSuccess(files: string[] | null): number | null {
    const newest = files?.at(-1);
    return newest === undefined ? null : timeOf((NAME.exec(newest) as RegExpExecArray)[1] as string);
  }

  view() {
    const { dir, hours, keep } = this.system.config.backup;
    const enabled = dir !== "";
    const files = enabled ? this.files() : null;
    const success = this.lastSuccess(files);
    return {
      enabled, every_hours: enabled ? hours : null, keep: enabled ? keep : null,
      files: files?.length ?? 0,
      last_attempt: this.lastAttempt === null ? null : new Date(this.lastAttempt).toISOString(),
      last_success: success === null ? null : new Date(success).toISOString(),
      error: enabled && files === null ? "no_folder" as const : this.error,
    };
  }

  /** Makes a backup when one is due; a failure is tried again after an hour and never stops the server. */
  async tick(): Promise<void> {
    const { dir, hours } = this.system.config.backup;
    if (dir === "" || this.running) return;
    const now = this.system.clock.wall().getTime();
    const success = this.lastSuccess(this.files());
    if (success !== null && now - success < hours * 3_600_000) return;
    if (this.error !== null && this.lastAttempt !== null && now - this.lastAttempt < RETRY_MS) return;
    this.running = true;
    this.lastAttempt = now;
    try {
      const failed = await this.run(now);
      if (failed !== null && failed !== this.error) this.system.emit("BACKUP_FAILED", "WARNING", { reason: failed });
      this.error = failed;
    } finally {
      this.running = false;
    }
  }

  private async run(now: number): Promise<BackupError | null> {
    const { dir, passphraseFile, keep } = this.system.config.backup;
    // The folder is not created: with the disk unmounted the backup would land on the system disk.
    try {
      if (!statSync(dir).isDirectory()) return "no_folder";
    } catch {
      return "no_folder";
    }
    let passphrase: string;
    try {
      passphrase = readFileSync(passphraseFile, "utf8").replace(/\r?\n$/, "");
    } catch {
      return "no_passphrase";
    }
    let document;
    try {
      document = await makeBackup(this.system, this.accounts, passphrase);
    } catch {
      return "no_passphrase";
    }
    const path = join(dir, `synwave-backup-${stampOf(now)}.json`);
    try {
      writePrivate(path, JSON.stringify(document));
    } catch {
      return "write_failed";
    }
    try {
      await readBackup(passphrase, JSON.parse(readFileSync(path, "utf8")));
    } catch {
      // One that cannot be read back is not a backup, and must not count as the latest.
      rmSync(path, { force: true });
      return "unreadable";
    }
    const files = this.files() ?? [];
    for (const name of files.slice(0, Math.max(0, files.length - keep))) rmSync(join(dir, name), { force: true });
    this.system.record({ actor: "server", role: "none", action: "backup.scheduled", target: "backup", outcome: "ACCEPTED" });
    return null;
  }
}
