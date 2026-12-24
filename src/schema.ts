// =============================================================================
// SYNWAVE - src/schema.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A small JSON Schema checker for the contracts in schemas/, without
// dependencies. It knows only the keywords those schemas use and refuses any
// other, so a rule is never skipped in silence.
import alarmSchema from "../schemas/alarm.schema.json" with { type: "json" };
import commandSchema from "../schemas/command.schema.json" with { type: "json" };
import commandResultSchema from "../schemas/command-result.schema.json" with { type: "json" };
import configTransactionSchema from "../schemas/config-transaction.schema.json" with { type: "json" };
import dabTelemetrySchema from "../schemas/dab-telemetry.schema.json" with { type: "json" };
import envelopeSchema from "../schemas/envelope.schema.json" with { type: "json" };
import eventSchema from "../schemas/event.schema.json" with { type: "json" };
import faultCatalogSchema from "../schemas/fault-catalog.schema.json" with { type: "json" };
import stateMachineSchema from "../schemas/state-machine.schema.json" with { type: "json" };
import fmTelemetrySchema from "../schemas/fm-telemetry.schema.json" with { type: "json" };
import multiplexConfigSchema from "../schemas/multiplex-config.schema.json" with { type: "json" };
import quantityCatalogSchema from "../schemas/quantity-catalog.schema.json" with { type: "json" };
import settingsCatalogSchema from "../schemas/settings-catalog.schema.json" with { type: "json" };
import telemetrySchema from "../schemas/telemetry.schema.json" with { type: "json" };

export type SchemaName = "state-machine" | "fault-catalog" | "alarm" | "command" | "command-result" | "config-transaction" | "dab-telemetry" | "envelope" | "event" | "fm-telemetry" | "multiplex-config" | "quantity-catalog" | "settings-catalog" | "telemetry";

type Schema = Record<string, unknown>;

const KEYWORDS = new Set(["$schema", "title", "description", "type", "required", "properties", "additionalProperties", "enum", "const",
  "minLength", "minimum", "maximum", "items", "format", "if", "then"]);
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const SCHEMAS: Record<SchemaName, Schema> = {
  "alarm": alarmSchema,
  "command": commandSchema,
  "command-result": commandResultSchema,
  "config-transaction": configTransactionSchema,
  "dab-telemetry": dabTelemetrySchema,
  "envelope": envelopeSchema,
  "event": eventSchema,
  "fault-catalog": faultCatalogSchema,
  "state-machine": stateMachineSchema,
  "fm-telemetry": fmTelemetrySchema,
  "multiplex-config": multiplexConfigSchema,
  "quantity-catalog": quantityCatalogSchema,
  "settings-catalog": settingsCatalogSchema,
  "telemetry": telemetrySchema,
};

/** Part of the program, so that a built package needs no schemas folder next to it. */
export function loadSchema(name: SchemaName): Schema {
  return SCHEMAS[name];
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
  if (typeof schema.maximum === "number" && typeof value === "number" && value > schema.maximum) found.push(`${where}: above ${schema.maximum}`);
  if (schema.items !== undefined && Array.isArray(value)) {
    value.forEach((item, index) => found.push(...schemaErrors(item, schema.items as Schema, `${where}[${index}]`)));
  }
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
