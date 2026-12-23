// =============================================================================
// SYNWAVE - src/reference.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The external time reference and the time left without it, as SYNWAVE-CORE
// (reference.py and timing.py) rules them. No figure is kept in the repository:
// they come from the private file of the installation, and a missing one leaves
// no time. Nothing here arms, transmits or mutes.

/** The fields of the timing file of SYNWAVE-CORE; the server shows only what the two periods give. */
const TIMING_FIELDS = [
  "holdover_fm_s", "holdover_dab_s", "error_fm_hz", "error_dab_hz", "max_resumes", "resume_window_s", "stable_return_s", "max_returns",
  "return_window_s", "peer_lost_s",
] as const;

export type Timing = Partial<Record<(typeof TIMING_FIELDS)[number], number>>;

/** A file that is not understood is refused whole, so that nothing goes on with half of it. */
export function parseTiming(value: unknown): Timing {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("the timing file is not understood");
  for (const [name, figure] of Object.entries(value)) {
    if (!(TIMING_FIELDS as readonly string[]).includes(name)) throw new Error("the timing file has an entry that is not understood");
    if (typeof figure !== "number" || !Number.isFinite(figure) || figure < 0 || (name.startsWith("max_") && !Number.isInteger(figure))) {
      throw new Error(`the timing file has a ${name} that is not valid`);
    }
  }
  return value as Timing;
}

/** Seconds left, never below zero. A period that is not configured, or a clock that moved back, leaves none. */
export function holdoverRemaining(lostAtMs: number, nowMs: number, period: number | undefined): number {
  const elapsed = (nowMs - lostAtMs) / 1000;
  if (period === undefined || !Number.isFinite(elapsed) || elapsed < 0) return 0;
  return Math.max(0, period - elapsed);
}
