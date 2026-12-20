// =============================================================================
// SYNWAVE - src/schema.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A small JSON Schema checker for the contracts in schemas/, without
// dependencies. It knows only the keywords those schemas use and refuses any
// other, so a rule is never skipped in silence.
import { readFileSync } from "node:fs";

export type SchemaName = "alarm" | "command" | "command-result" | "config-transaction" | "envelope" | "event" | "telemetry";

type Schema = Record<string, unknown>;

const KEYWORDS = new Set(["$schema", "title", "description", "type", "required", "properties", "additionalProperties", "enum", "const",
  "minLength", "minimum", "format", "if", "then"]);
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const cache = new Map<SchemaName, Schema>();

/** The same relative path works from src/ and from the bundle in dist/. */
export function loadSchema(name: SchemaName): Schema {
  let schema = cache.get(name);
  if (schema === undefined) {
    schema = JSON.parse(readFileSync(new URL(`../schemas/${name}.schema.json`, import.meta.url), "utf8")) as Schema;
    cache.set(name, schema);
  }
  return schema;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function is(value: unknown, kind: string): boolean {
  if (kind === "object") return isObject(value);
  if (kind === "array") return Array.isArray(value);
  if (kind === "integer") return Number.isInteger(value);
  if (kind === "number") return typeof value === "number" && Number.isFinite(value);
  if (kind === "null") return value === null;
  return typeof value === kind;
}

/** Every way in which `value` does not satisfy `schema`; empty when it does. */
export function schemaErrors(value: unknown, schema: Schema, where = "$"): string[] {
  const unknown = Object.keys(schema).filter((key) => !KEYWORDS.has(key));
  if (unknown.length > 0) throw new Error(`unsupported keywords: ${unknown.join(", ")}`);
  if (schema.type !== undefined) {
    const kinds = (Array.isArray(schema.type) ? schema.type : [schema.type]) as string[];
    if (!kinds.some((kind) => is(value, kind))) return [`${where}: not of type ${kinds.join(" or ")}`];
  }
  const found: string[] = [];
  if ("const" in schema && value !== schema.const) found.push(`${where}: must be ${String(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) found.push(`${where}: not an allowed value`);
  if (typeof value === "string") {
    if (value.length < Number(schema.minLength ?? 0)) found.push(`${where}: too short`);
    if (schema.format !== undefined) {
      if (schema.format !== "date-time") throw new Error(`unsupported format: ${String(schema.format)}`);
      if (!DATE_TIME.test(value) || Number.isNaN(Date.parse(value))) found.push(`${where}: not a date and time with a time zone`);
    }
  }
  if (typeof schema.minimum === "number" && typeof value === "number" && value < schema.minimum) found.push(`${where}: below ${schema.minimum}`);
  if (isObject(value)) {
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    for (const key of (schema.required ?? []) as string[]) {
      if (!Object.hasOwn(value, key)) found.push(`${where}: ${key} is missing`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) found.push(...schemaErrors(item, properties[key] as Schema, `${where}.${key}`));
      else if (schema.additionalProperties === false) found.push(`${where}: ${key} is not a known field`);
    }
  }
  if (schema.if !== undefined && schemaErrors(value, schema.if as Schema, where).length === 0) {
    found.push(...schemaErrors(value, (schema.then ?? {}) as Schema, where));
  }
  return found;
}

export function checkSchema(value: unknown, name: SchemaName): string[] {
  return schemaErrors(value, loadSchema(name));
}
