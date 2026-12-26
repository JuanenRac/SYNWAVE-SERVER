// =============================================================================
// SYNWAVE - src/preferences.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// What each user likes to see: language, theme and units. Kept by the name of
// whoever asks, in preferences.json of the data folder; it changes nothing of
// the transmitter.
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";

export const PREFERENCE_VALUES = {
  language: ["en", "es", "de", "fr", "it", "ja", "zh", "pt"],
  theme: ["system", "light", "dark"],
  temperature_unit: ["celsius", "fahrenheit"],
  power_unit: ["watt", "dbm"],
  /** How much of the RDS editor the user sees; `rds2` is `complete` with the RDS2 carriers. It grants and switches nothing. */
  rds_profile: ["basic", "intermediate", "advanced", "complete", "rds2"],
} as const;

export type PreferenceName = keyof typeof PREFERENCE_VALUES;
export type Preferences = Record<PreferenceName, string>;
export type PreferencesDocument = { version: 1; users: Record<string, Partial<Preferences>> };

const DEFAULTS: Preferences = { language: "en", theme: "system", temperature_unit: "celsius", power_unit: "watt", rds_profile: "basic" };
const USERS_MAX = 256;

const allowed = (name: string, value: unknown) => Object.hasOwn(PREFERENCE_VALUES, name) &&
  (PREFERENCE_VALUES[name as PreferenceName] as readonly unknown[]).includes(value);

/** A document that is not understood is refused whole. */
export function parsePreferencesDocument(value: unknown): PreferencesDocument {
  const bad = () => new Error("the preferences are not understood");
  if (!isObject(value) || value.version !== 1 || !isObject(value.users)) throw bad();
  const users = Object.entries(value.users);
  if (users.length > USERS_MAX || !users.every(([, chosen]) => isObject(chosen) &&
    Object.entries(chosen).every(([name, item]) => allowed(name, item)))) throw bad();
  return value as unknown as PreferencesDocument;
}

export class PreferencesStore {
  private readonly file: JsonFile | null;
  private users = new Map<string, Partial<Preferences>>();
  loadFailed = false;
  saveFailed = false;

  constructor(dataDir: string, stamp: () => number) {
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "preferences.json");
    try {
      const document = this.file?.read() ?? null;
      if (document !== null) this.users = new Map(Object.entries(parsePreferencesDocument(document).users));
    } catch (error) {
      console.error("the preferences cannot be used:", (error as Error).message);
      this.file?.setAside(stamp());
      this.loadFailed = true;
    }
  }

  view(actor: string) {
    return { preferences: { ...DEFAULTS, ...this.users.get(actor) }, choices: PREFERENCE_VALUES };
  }

  /** Changes what is named and leaves the rest. */
  write(actor: string, changes: unknown) {
    const entries = isObject(changes) ? Object.entries(changes) : [];
    if (entries.length === 0 || !entries.every(([name, value]) => allowed(name, value))) {
      throw new ApiError("INVALID_SCHEMA", `preferences holds one or more of ${Object.keys(PREFERENCE_VALUES).join(", ")}, with one of its choices.`);
    }
    if (!this.users.has(actor) && this.users.size >= USERS_MAX) throw new ApiError("RESOURCE_EXHAUSTED");
    this.users.set(actor, { ...this.users.get(actor), ...(changes as Partial<Preferences>) });
    this.save();
    return this.view(actor);
  }

  /** A removed account leaves nothing for one created later with its name. */
  forget(actor: string): void {
    if (this.users.delete(actor)) this.save();
  }

  document(): PreferencesDocument {
    return { version: 1, users: Object.fromEntries(this.users) };
  }

  restore(document: PreferencesDocument): void {
    this.users = new Map(Object.entries(document.users));
    this.save();
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the preferences cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }
}
