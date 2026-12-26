// =============================================================================
// SYNWAVE - src/equipment.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The equipment profile: what the unit is for and its power model, as the factory fixed it (synwave_core.equipment of
// SYNWAVE-CORE). It hides or disables and removes nothing. Until the factory fixes one, every function is available. A
// stored profile that cannot be understood gives nothing that goes on air, and its file is kept until the factory
// fixes it again. No figure of a real power model is written here.
import catalog from "../schemas/catalog/equipment.json" with { type: "json" };
import outputs from "../schemas/catalog/outputs.json" with { type: "json" };
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";

export const EQUIPMENT_FILE = "equipment.json";

export type Purpose = "FM" | "DAB" | "FM_DAB";
export type Feature = keyof typeof catalog.features;

export interface PowerModel {
  id: string | null;
  pa_module_type: string | null;
  pa_modules: number | null;
  max_fm_w: number | null;
  max_dab_w: number | null;
  /** The highest ceiling of the output level of the Carrier this model allows. */
  max_level_dbm: number | null;
}

export interface EquipmentProfile {
  purpose: Purpose;
  dac_module: "ECO" | "PRO" | null;
  power_model: PowerModel;
}

const NO_POWER: PowerModel = { id: null, pa_module_type: null, pa_modules: null, max_fm_w: null, max_dab_w: null, max_level_dbm: null };

export const DEFAULT_PROFILE: EquipmentProfile = { purpose: catalog.default_purpose as Purpose, dac_module: null, power_model: NO_POWER };

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const named = (value: unknown, size: number) => typeof value === "string" && value.length <= size && /^[A-Za-z0-9._ -]+$/.test(value);

const POWER_CHECKS: Record<keyof PowerModel, (value: unknown) => boolean> = {
  id: (value) => named(value, 64),
  pa_module_type: (value) => named(value, 32),
  pa_modules: (value) => finite(value) && catalog.pa_module_counts.includes(value),
  max_fm_w: (value) => finite(value) && value > 0,
  max_dab_w: (value) => finite(value) && value > 0,
  max_level_dbm: finite,
};

/** The profile of a document, or the name of the field that is not understood. Nothing is guessed. */
export function parseProfile(document: unknown): EquipmentProfile | { field: string } {
  if (!isObject(document) || Object.keys(document).some((key) => !["purpose", "dac_module", "power_model"].includes(key))) {
    return { field: "profile" };
  }
  const { purpose } = document;
  if (!catalog.purposes.includes(purpose as string)) return { field: "purpose" };
  const module = document.dac_module ?? null;
  const modules: Record<string, string[]> = catalog.dac_modules;
  if (module !== null && !(typeof module === "string" && Object.hasOwn(modules, module) && modules[module]?.includes(purpose as string))) {
    return { field: "dac_module" };
  }
  const power = document.power_model ?? {};
  if (!isObject(power) || Object.keys(power).some((key) => !Object.hasOwn(POWER_CHECKS, key))) return { field: "power_model" };
  for (const [name, value] of Object.entries(power)) {
    if (value !== null && !POWER_CHECKS[name as keyof PowerModel](value)) return { field: `power_model.${name}` };
  }
  return { purpose: purpose as Purpose, dac_module: module as EquipmentProfile["dac_module"], power_model: { ...NO_POWER, ...power } as PowerModel };
}

export function featuresOf(purpose: Purpose | null): Record<Feature, boolean> {
  return Object.fromEntries(Object.entries(catalog.features)
    .map(([name, allowed]) => [name, purpose !== null && allowed.includes(purpose)])) as Record<Feature, boolean>;
}

/** The groups of the settings catalog a client shows; the others are hidden, their values are kept. */
export function settingGroups(purpose: Purpose | null): string[] {
  const available = featuresOf(purpose);
  return Object.entries(catalog.setting_groups)
    .filter(([, needed]) => needed === null || available[needed as Feature]).map(([group]) => group);
}

export function outputCounts(purpose: Purpose | null): { fm: number; dab: number } {
  const available = featuresOf(purpose);
  return { fm: available.fm ? outputs.fm.outputs : 0, dab: available.dab ? outputs.dab.outputs : 0 };
}

/** The settings that would put in use a channel the profile excludes. Taking one out of use is always allowed. */
export function refusedChanges(purpose: Purpose | null, changes: Record<string, unknown>): string[] {
  const available = featuresOf(purpose);
  return Object.entries(changes).filter(([key, value]) => {
    const band = /^(fm|dab)\.\d+\.enabled$/.exec(key)?.[1];
    return band !== undefined && value === true && !available[band as "fm" | "dab"];
  }).map(([key]) => key).sort();
}

interface Stored {
  version: 1;
  revision: number;
  /** null: the factory took its profile back. */
  profile: EquipmentProfile | null;
  set_by: string;
  set_at: string;
}

function parseStored(document: unknown): Stored {
  const bad = () => new Error("the equipment profile is not understood");
  if (!isObject(document) || document.version !== 1 || !Number.isInteger(document.revision) ||
    typeof document.set_by !== "string" || typeof document.set_at !== "string") throw bad();
  if (document.profile !== null) {
    const profile = parseProfile(document.profile);
    if ("field" in profile) throw bad();
  }
  return document as unknown as Stored;
}

export class EquipmentStore {
  private readonly file: JsonFile | null;
  private stored: Stored | null = null;
  loadFailed = false;

  constructor(dataDir: string) {
    this.file = dataDir === "" ? null : new JsonFile(dataDir, EQUIPMENT_FILE);
    try {
      const document = this.file?.read() ?? null;
      if (document !== null) this.stored = parseStored(document);
    } catch (error) {
      // Kept where it is: the next start must not read "no profile" and make everything available.
      console.error("the equipment profile cannot be used:", (error as Error).message);
      this.loadFailed = true;
    }
  }

  get purpose(): Purpose | null {
    if (this.loadFailed) return null;
    return this.stored?.profile?.purpose ?? DEFAULT_PROFILE.purpose;
  }

  get maxLevelDbm(): number | null {
    return this.stored?.profile?.power_model.max_level_dbm ?? null;
  }

  view(writable: boolean) {
    const profile = this.stored?.profile ?? null;
    const shown = profile ?? DEFAULT_PROFILE;
    const purpose = this.purpose;
    return {
      profile_version: catalog.equipment_version,
      source: this.loadFailed ? "unreadable" : profile === null ? "default" : "factory",
      revision: this.stored?.revision ?? 0,
      purpose,
      dac_module: shown.dac_module,
      power_model: { ...NO_POWER, ...shown.power_model },
      features: featuresOf(purpose),
      outputs: outputCounts(purpose),
      setting_groups: settingGroups(purpose),
      factory_writable: writable,
      set_by: this.stored?.set_by ?? null,
      set_at: this.stored?.set_at ?? null,
    };
  }

  /** Stores a profile, or null for the default. Returns what was in force and what is, for the audit. */
  replace(base: unknown, profile: EquipmentProfile | null, actor: string, at: Date): { before: unknown; after: unknown } {
    const revision = this.stored?.revision ?? 0;
    if (typeof base !== "number" || !Number.isInteger(base) || base < 0) {
      throw new ApiError("INVALID_SCHEMA", "base_revision must be a whole number.");
    }
    if (base !== revision) throw new ApiError("STALE_REVISION");
    const next: Stored = { version: 1, revision: revision + 1, profile, set_by: actor, set_at: at.toISOString() };
    const before = this.loadFailed ? "unreadable" : (this.stored?.profile ?? null);
    if (this.loadFailed) this.file?.setAside(at.getTime());
    this.file?.write(next);
    this.stored = next;
    this.loadFailed = false;
    return { before, after: profile };
  }
}
