// =============================================================================
// SYNWAVE - src/programme/service.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The programme in force: what the timetable says at this time of the clock,
// with a manual override on top, what comes next and what is kept on disk.
// It is given a clock and a way to announce events, and nothing else: it cannot
// arm, enable or mute the transmitter.
import { ApiError } from "../errors.ts";
import { isObject } from "../schema.ts";
import type { Clock } from "../simulator.ts";
import { JsonFile } from "../store.ts";
import {
  EMPTY_TIMETABLE, FIELDS, occurrences, parseProgramme, parseTimetable, TimetableError,
  type Field, type Occurrence, type Problem, type Programme, type Timetable,
} from "./timetable.ts";
import { DAY_MS, localText } from "./time.ts";

export const PREVIEW_DAYS_MAX = 31;
const PREVIEW_CHANGES_MAX = 200;
export const OVERRIDE_MINUTES_MAX = 10_080;

export interface Override {
  changes: Programme;
  actor: string;
  since: string;
  /** null: until somebody releases it. */
  until: string | null;
}

export interface Effective {
  programme: Programme;
  /** Where each field comes from: "default", "override" or the identifier of an entry. */
  sources: Partial<Record<Field, string>>;
}

export interface Change extends Effective {
  at_utc: string;
  local: string;
}

export interface ProgrammeDocument {
  version: 1;
  revision: number;
  timetable: Timetable;
  override: Override | null;
}

/** Another source of programme fields, over the timetable and under the manual override. */
export interface Overlay {
  /** What it says for a span of time, worked out once for all the instants of that span. */
  window: (from: number, to: number) => OverlayWindow;
  names: () => [string, string][];
}

export interface OverlayWindow {
  programme: (instant: number) => { changes: Programme; sources: Effective["sources"] };
  /** The instants of the span at which it may change. */
  boundaries: number[];
}

type Announce = (type: "PROGRAMME_CHANGED" | "TIMETABLE_CHANGED" | "PROGRAMME_OVERRIDE", payload: Record<string, unknown>) => void;

function overrideFrom(value: unknown): Override | null {
  if (value === null || value === undefined) return null;
  const problems: string[] = [];
  if (!isObject(value) || typeof value.actor !== "string" || typeof value.since !== "string" ||
    !(value.until === null || (typeof value.until === "string" && Number.isFinite(Date.parse(value.until))))) {
    throw new Error("the saved override is not understood");
  }
  const changes = parseProgramme(value.changes, (field) => problems.push(field));
  if (problems.length > 0) throw new Error("the saved override is not understood");
  return { changes, actor: value.actor, since: value.since, until: value.until as string | null };
}

/** A saved document that is not understood is refused whole. */
export function parseProgrammeDocument(value: unknown): ProgrammeDocument {
  if (!isObject(value) || value.version !== 1 || typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw new Error("the saved timetable is not understood");
  }
  return { version: 1, revision: value.revision, timetable: parseTimetable(value.timetable), override: overrideFrom(value.override) };
}

const refused = (problems: Problem[]) => new ApiError("INVALID_SCHEMA", "The timetable is not valid.", { problems });

export class ProgrammeService {
  revision = 0;
  timetable: Timetable = structuredClone(EMPTY_TIMETABLE);
  override: Override | null = null;
  saveFailed = false;
  private current: Effective = { programme: {}, sources: {} };
  /** The current programme holds from computedAt until this instant of the wall clock. */
  private validUntil = 0;
  private computedAt = 0;
  private readonly clock: Clock;
  private readonly file: JsonFile | null;
  private readonly announce: Announce;
  /** True when there was a saved document and it could not be used; the file is kept aside. */
  readonly loadFailed: boolean = false;

  private overlay: Overlay | null = null;

  constructor(clock: Clock, dataDir: string, announce: Announce) {
    this.clock = clock;
    this.announce = announce;
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "programme.json");
    if (this.file !== null) {
      try {
        const saved = this.file.read();
        if (saved !== null) this.apply(parseProgrammeDocument(saved));
      } catch (error) {
        console.error("the saved timetable cannot be used:", (error as Error).message);
        this.file.setAside(clock.wall().getTime());
        this.loadFailed = true;
      }
    }
    this.refresh(this.clock.wall().getTime());
  }

  /** Set once, when the server is put together: it is not a change to announce. */
  setOverlay(overlay: Overlay): void {
    this.overlay = overlay;
    this.refresh(this.clock.wall().getTime());
  }

  /** Recomputes after a change of the overlay. */
  reconsider(): void {
    this.update(this.clock.wall().getTime());
  }

  private apply(document: ProgrammeDocument): void {
    this.revision = document.revision;
    this.timetable = document.timetable;
    this.override = document.override;
  }

  document(): ProgrammeDocument {
    return { version: 1, revision: this.revision, timetable: this.timetable, override: this.override };
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the timetable cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }

  /** The programme at an instant, from the runs that were made for a window around it. */
  private effectiveAt(instant: number, runs: Occurrence[], override: Override | null, overlay: OverlayWindow | undefined): Effective {
    const programme: Programme = {};
    const sources: Effective["sources"] = {};
    const layer = (changes: Programme, source: string) => {
      for (const field of FIELDS) {
        if (changes[field] === undefined) continue;
        Object.assign(programme, { [field]: structuredClone(changes[field]) });
        sources[field] = source;
      }
    };
    layer(this.timetable.defaults, "default");
    for (const kind of ["weekly", "event"]) {
      for (const run of runs) if (run.kind === kind && run.start <= instant && instant < run.end) layer(run.changes, run.id);
    }
    if (overlay !== undefined) {
      const over = overlay.programme(instant);
      for (const field of FIELDS) {
        if (over.changes[field] === undefined) continue;
        Object.assign(programme, { [field]: structuredClone(over.changes[field]) });
        sources[field] = over.sources[field] as string;
      }
    }
    if (override !== null && (override.until === null || instant < Date.parse(override.until))) layer(override.changes, "override");
    return { programme, sources };
  }

  private boundaries(from: number, to: number, runs: Occurrence[], overlay: OverlayWindow | undefined): number[] {
    const found = new Set<number>(overlay?.boundaries);
    for (const run of runs) {
      if (run.start === run.end) continue;
      if (run.start > from && run.start <= to) found.add(run.start);
      if (run.end > from && run.end <= to) found.add(run.end);
    }
    const until = this.override?.until;
    if (until != null) {
      const at = Date.parse(until);
      if (at > from && at <= to) found.add(at);
    }
    return [...found].sort((a, b) => a - b);
  }

  private refresh(now: number): void {
    const runs = occurrences(this.timetable, now, now + DAY_MS);
    const overlay = this.overlay?.window(now, now + DAY_MS);
    this.current = this.effectiveAt(now, runs, this.override, overlay);
    this.computedAt = now;
    this.validUntil = this.boundaries(now, now + DAY_MS, runs, overlay)[0] ?? now + DAY_MS;
  }

  /** Recomputes at now and announces what changed. */
  private update(now: number): void {
    const before = JSON.stringify(this.current.programme);
    this.refresh(now);
    if (JSON.stringify(this.current.programme) !== before) {
      this.announce("PROGRAMME_CHANGED", { programme: this.current.programme, sources: this.current.sources });
    }
  }

  /** Called with every reading. A clock that was set back is followed too. */
  tick(): void {
    const now = this.clock.wall().getTime();
    const expired = this.override?.until != null && now >= Date.parse(this.override.until);
    if (expired) {
      this.override = null;
      this.save();
      this.announce("PROGRAMME_OVERRIDE", { active: false, reason: "expired" });
    }
    if (expired || now >= this.validUntil || now < this.computedAt) this.update(now);
  }

  /** The changes of the programme after `from`, up to `days` later, and the runs that will not happen. */
  preview(from: number, days: number) {
    const to = from + days * DAY_MS;
    const runs = occurrences(this.timetable, from, to);
    const changes: Change[] = [];
    const overlay = this.overlay?.window(from, to);
    let previous = JSON.stringify(this.effectiveAt(from, runs, this.override, overlay).programme);
    let truncated = false;
    for (const instant of this.boundaries(from, to, runs, overlay)) {
      const effective = this.effectiveAt(instant, runs, this.override, overlay);
      const text = JSON.stringify(effective.programme);
      if (text === previous) continue;
      previous = text;
      if (changes.length === PREVIEW_CHANGES_MAX) {
        truncated = true;
        break;
      }
      changes.push({ at_utc: new Date(instant).toISOString(), local: localText(this.timetable.time_zone, instant), ...effective });
    }
    const skipped = runs.filter((run) => run.start === run.end && run.start >= from)
      .map((run) => ({ entry: run.id, name: run.name, at_utc: new Date(run.start).toISOString(), reason: "clock_skips_it" }));
    return { time_zone: this.timetable.time_zone, from_utc: new Date(from).toISOString(), days, changes, skipped, truncated };
  }

  view() {
    this.tick();
    const now = this.clock.wall().getTime();
    const names = new Map<string, string>([
      ...[...this.timetable.weekly, ...this.timetable.events].map((entry): [string, string] => [entry.id, entry.name]),
      ...(this.overlay?.names() ?? []),
    ]);
    const used = new Set(Object.values(this.current.sources));
    return {
      time_zone: this.timetable.time_zone,
      revision: this.revision,
      now_utc: new Date(now).toISOString(),
      now_local: localText(this.timetable.time_zone, now),
      programme: this.current.programme,
      sources: this.current.sources,
      entries: [...names].filter(([id]) => used.has(id)).map(([id, name]) => ({ id, name })),
      override: this.override,
      next: this.preview(now, PREVIEW_DAYS_MAX).changes[0] ?? null,
    };
  }

  stored() {
    return { revision: this.revision, timetable: this.timetable };
  }

  /** Replaces the whole timetable; it has to be built on the revision in force. */
  replace(baseRevision: unknown, value: unknown) {
    if (typeof baseRevision !== "number" || !Number.isInteger(baseRevision) || baseRevision < 0) {
      throw new ApiError("INVALID_SCHEMA", "base_revision must be a whole number.");
    }
    let table: Timetable;
    try {
      table = parseTimetable(value);
    } catch (error) {
      if (error instanceof TimetableError) throw refused(error.problems);
      throw error;
    }
    if (baseRevision !== this.revision) throw new ApiError("STALE_REVISION", "The request was built on an older timetable.");
    this.timetable = table;
    this.revision += 1;
    this.save();
    this.announce("TIMETABLE_CHANGED", { revision: this.revision });
    this.update(this.clock.wall().getTime());
    return this.view();
  }

  /** Puts fields on top of the timetable, for some minutes or until released. It replaces an override in force. */
  force(actor: string, changes: unknown, minutes: unknown) {
    const problems: Problem[] = [];
    const parsed = parseProgramme(changes, (field, problem) => problems.push({ field, problem }));
    if (problems.length === 0 && Object.keys(parsed).length === 0) problems.push({ field: "changes", problem: "must set at least one field" });
    if (problems.length > 0) throw new ApiError("INVALID_SCHEMA", "The override is not valid.", { problems });
    if (minutes !== undefined && !(typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 1 && minutes <= OVERRIDE_MINUTES_MAX)) {
      throw new ApiError("INVALID_SCHEMA", `minutes must be a whole number from 1 to ${OVERRIDE_MINUTES_MAX}.`);
    }
    const now = this.clock.wall().getTime();
    this.override = {
      changes: parsed, actor, since: new Date(now).toISOString(),
      until: minutes === undefined ? null : new Date(now + minutes * 60_000).toISOString(),
    };
    this.save();
    this.announce("PROGRAMME_OVERRIDE", { active: true, until: this.override.until });
    this.update(now);
    return this.view();
  }

  release() {
    this.tick();
    if (this.override === null) throw new ApiError("INVALID_STATE", "There is no override to release.");
    this.override = null;
    this.save();
    this.announce("PROGRAMME_OVERRIDE", { active: false, reason: "released" });
    this.update(this.clock.wall().getTime());
    return this.view();
  }

  /** Takes the timetable of a backup, as a new revision; an override is not brought back. */
  restore(document: ProgrammeDocument): void {
    this.timetable = document.timetable;
    this.override = null;
    this.revision = Math.max(this.revision, document.revision) + 1;
    this.save();
    this.announce("TIMETABLE_CHANGED", { revision: this.revision });
    this.update(this.clock.wall().getTime());
  }
}
