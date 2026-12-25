// =============================================================================
// SYNWAVE - src/calibrationOrder.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The shape of a step of the level calibration of the RF analyzer. The analyzer
// checks every figure again; here only the known keys of each action are passed
// on, and a profile saved without a span gets the usual one.
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";

/** How far from the reference a level profile holds unless another span is written. */
export const SPAN_HZ_DEFAULT = 5_000_000;

const KEYS: Record<string, readonly string[]> = {
  enable: ["enabled"],
  measure_level: ["reference_hz", "reference_dbm"],
  measure_frequency: ["reference_hz", "method"],
  save: ["name", "antenna", "attenuator_db", "span_hz"],
  discard: [],
  select: ["profile"],
  delete: ["name"],
};
const TEXTS = ["name", "antenna", "method", "profile"];
const NUMBERS = ["reference_hz", "reference_dbm", "attenuator_db", "span_hz"];

export function calibrationOrder(sent: unknown): Record<string, unknown> {
  if (!isObject(sent) || typeof sent.action !== "string" || !Object.hasOwn(KEYS, sent.action)) {
    throw new ApiError("INVALID_SCHEMA", `action is one of ${Object.keys(KEYS).join(", ")}.`);
  }
  const allowed = KEYS[sent.action]!;
  const good = Object.entries(sent).every(([key, value]) => {
    if (key === "action") return true;
    if (!allowed.includes(key)) return false;
    if (key === "enabled") return typeof value === "boolean";
    if (NUMBERS.includes(key)) return typeof value === "number" && Number.isFinite(value);
    if (key === "profile" && value === null) return true;
    return TEXTS.includes(key) && typeof value === "string" && value.length <= 64;
  });
  if (!good || (sent.action === "enable" && sent.enabled === undefined) || (sent.action === "select" && sent.profile === undefined)) {
    throw new ApiError("INVALID_SCHEMA", `${sent.action} takes: ${allowed.join(", ") || "nothing else"}.`);
  }
  return sent.action === "save" && sent.span_hz === undefined ? { ...sent, span_hz: SPAN_HZ_DEFAULT } : sent;
}
