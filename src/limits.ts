// =============================================================================
// SYNWAVE - src/limits.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The limits a configuration transaction is checked against before it may be
// prepared. They come from a file the operator owns (SYNWAVE_TXN_LIMITS_FILE);
// the code holds no radio limit of its own.
import type { Settings } from "./simulator.ts";

export type Rule =
  | { type: "number"; min?: number; max?: number }
  | { type: "string"; values?: string[]; max_length?: number }
  | { type: "boolean" };

export interface Limits {
  /** A setting with no rule is refused unless this is true. */
  allowUnknown: boolean;
  rules: Record<string, Rule>;
}

function bad(message: string): never {
  throw new Error(`transaction limits: ${message}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalNumber(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) bad(`${name} must be a number`);
  return value;
}

/** Reads the document of the limits file; a document that is not fully understood is an error, never ignored. */
const RULE_FIELDS: Record<string, readonly string[]> = {
  number: ["type", "min", "max"],
  string: ["type", "values", "max_length"],
  boolean: ["type"],
};

export function parseLimits(document: unknown): Limits {
  if (!isObject(document)) bad("the file must hold an object");
  for (const key of Object.keys(document)) if (!["allow_unknown", "rules"].includes(key)) bad(`unknown field ${key}`);
  if (document.allow_unknown !== undefined && typeof document.allow_unknown !== "boolean") bad("allow_unknown must be true or false");
  if (!isObject(document.rules)) bad("rules must be an object");
  const rules: Record<string, Rule> = {};
  for (const [name, raw] of Object.entries(document.rules)) {
    if (!isObject(raw)) bad(`the rule of ${name} must be an object`);
    const known = typeof raw.type === "string" && Object.hasOwn(RULE_FIELDS, raw.type) ? RULE_FIELDS[raw.type] : undefined;
    for (const key of Object.keys(raw)) if (known !== undefined && !known.includes(key)) bad(`the rule of ${name} has an unknown field ${key}`);
    const set = (rule: Rule) => Object.defineProperty(rules, name, { value: rule, enumerable: true, writable: true, configurable: true });
    if (raw.type === "number") {
      const min = optionalNumber(raw.min, `${name}.min`);
      const max = optionalNumber(raw.max, `${name}.max`);
      if (min !== undefined && max !== undefined && min > max) bad(`${name}: min is above max`);
      set({ type: "number", ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) });
    } else if (raw.type === "string") {
      const maxLength = optionalNumber(raw.max_length, `${name}.max_length`);
      if (raw.values !== undefined && (!Array.isArray(raw.values) || raw.values.length === 0 || !raw.values.every((v) => typeof v === "string"))) {
        bad(`${name}.values must be a list of texts`);
      }
      set({
        type: "string", ...(raw.values === undefined ? {} : { values: raw.values as string[] }),
        ...(maxLength === undefined ? {} : { max_length: maxLength }),
      });
    } else if (raw.type === "boolean") {
      set({ type: "boolean" });
    } else {
      bad(`the rule of ${name} needs a type: number, string or boolean`);
    }
  }
  return { allowUnknown: document.allow_unknown === true, rules };
}

/** The settings that break a rule, with the reason; an empty list means the change is inside the limits. */
export function violations(settings: Settings, limits: Limits): { setting: string; reason: string }[] {
  const found: { setting: string; reason: string }[] = [];
  for (const [name, value] of Object.entries(settings)) {
    const rule = Object.hasOwn(limits.rules, name) ? limits.rules[name] : undefined;
    if (rule === undefined) {
      if (!limits.allowUnknown) found.push({ setting: name, reason: "no rule for this setting" });
    } else if (typeof value !== rule.type) {
      found.push({ setting: name, reason: `expected ${rule.type}` });
    } else if (rule.type === "number") {
      const n = value as number;
      if (!Number.isFinite(n)) found.push({ setting: name, reason: "not a finite number" });
      else if (rule.min !== undefined && n < rule.min) found.push({ setting: name, reason: "below the minimum" });
      else if (rule.max !== undefined && n > rule.max) found.push({ setting: name, reason: "above the maximum" });
    } else if (rule.type === "string") {
      const s = value as string;
      if (rule.values !== undefined && !rule.values.includes(s)) found.push({ setting: name, reason: "not an allowed value" });
      else if (rule.max_length !== undefined && s.length > rule.max_length) found.push({ setting: name, reason: "too long" });
    }
  }
  return found;
}
