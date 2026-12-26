// =============================================================================
// SYNWAVE - src/rds2.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The client side of the additional carriers of RDS2: the plan is set, checked
// and shown, and nothing else. No encoder here takes it, so nothing is sent: it
// is simulation only and off from the factory. The text of the plan follows the
// order proposed by NEXUSWAVE-NODE-RDS (rds2.on, rds2.level.1 to 3).

/** The frequencies of the three carriers beside the one at 57 kHz, in kHz. */
export const RDS2_CARRIERS_KHZ = [66.5, 71.25, 76] as const;
/** Peak deviation of one carrier, of the carrier at 57 kHz and of all of them together, in kHz. */
export const RDS2_LEVEL_MAX_KHZ = 3.5;
export const RDS1_LEVEL_KHZ = 2;
export const RDS2_TOTAL_MAX_KHZ = 7.5;
/** What an encoder has to offer before this plan may be sent to it. */
export const RDS2_CAPABILITY = "rds2.apply";

export interface Rds2 {
  on: boolean;
  /** One level for each carrier; 0 leaves that carrier out. */
  levels_khz: number[];
}

export const DEFAULT_RDS2: Rds2 = { on: false, levels_khz: [0, 0, 0] };

const tenths = (khz: number) => Math.round(khz * 10);
const isLevel = (khz: unknown): khz is number =>
  typeof khz === "number" && khz >= 0 && khz <= RDS2_LEVEL_MAX_KHZ && Math.abs(khz * 10 - tenths(khz)) < 1e-6;

export function parseRds2(value: unknown, report: (field: string, problem: string) => void): Rds2 {
  const given = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (given === null || Object.keys(given).some((key) => key !== "on" && key !== "levels_khz")) {
    report("rds2", "holds on and levels_khz");
    return structuredClone(DEFAULT_RDS2);
  }
  const { on, levels_khz: levels } = given;
  if (typeof on !== "boolean") report("rds2.on", "must be true or false");
  if (!Array.isArray(levels) || levels.length !== RDS2_CARRIERS_KHZ.length || !levels.every(isLevel)) {
    report("rds2.levels_khz", `must list ${RDS2_CARRIERS_KHZ.length} levels from 0 to ${RDS2_LEVEL_MAX_KHZ} kHz in steps of 0.1`);
    return structuredClone(DEFAULT_RDS2);
  }
  if (tenths(RDS1_LEVEL_KHZ) + levels.reduce((sum: number, khz: number) => sum + tenths(khz), 0) > tenths(RDS2_TOTAL_MAX_KHZ)) {
    report("rds2.levels_khz", `all carriers together, with ${RDS1_LEVEL_KHZ} kHz for the one at 57 kHz, stay within ${RDS2_TOTAL_MAX_KHZ} kHz`);
  }
  return { on: on === true, levels_khz: [...levels] };
}

/** The plan as it is shown: never applied, because no encoder offers it. */
export function rds2View(plan: Rds2) {
  return {
    simulated: true,
    applied: false,
    capability: RDS2_CAPABILITY,
    carriers: RDS2_CARRIERS_KHZ.map((khz, index) => ({ number: index + 1, khz, level_khz: plan.levels_khz[index] as number })),
    total_khz: plan.on ? (tenths(RDS1_LEVEL_KHZ) + plan.levels_khz.reduce((sum, khz) => sum + tenths(khz), 0)) / 10 : RDS1_LEVEL_KHZ,
    order: [`rds2.on=${plan.on ? 1 : 0}`, ...plan.levels_khz.map((khz, index) => `rds2.level.${index + 1}=${khz.toFixed(1)}`), ""].join("\n"),
  };
}
