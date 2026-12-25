// =============================================================================
// SYNWAVE - src/stationSwitches.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The switches of the multiplex editor: every function of the streaming
// stations can be turned off by who configures, kept in station-switches.json
// of the data folder. A switch that is off refuses the order here, whatever the
// client shows. Turning something off (the output, the monitor, the stream under
// test) is never refused. None of these functions reaches a transmitter.
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";

export const STATION_SWITCHES = ["edit", "ensemble", "order", "setups", "output", "preview", "listen", "monitor", "levels", "network", "sources"] as const;
export type StationSwitch = (typeof STATION_SWITCHES)[number];
export type StationSwitches = Record<StationSwitch, boolean>;
export type StationSwitchesDocument = { version: 1; switches: Partial<StationSwitches> };

const allowed = (name: string, value: unknown) => (STATION_SWITCHES as readonly string[]).includes(name) && typeof value === "boolean";

/** A document that is not understood is refused whole. */
export function parseStationSwitchesDocument(value: unknown): StationSwitchesDocument {
  if (!isObject(value) || value.version !== 1 || !isObject(value.switches) ||
    !Object.entries(value.switches).every(([name, on]) => allowed(name, on))) throw new Error("the switches of the stations are not understood");
  return value as unknown as StationSwitchesDocument;
}

export class StationSwitchStore {
  private readonly file: JsonFile | null;
  private chosen: Partial<StationSwitches> = {};
  loadFailed = false;
  saveFailed = false;

  constructor(dataDir: string, stamp: () => number) {
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "station-switches.json");
    try {
      const document = this.file?.read() ?? null;
      if (document !== null) this.chosen = { ...parseStationSwitchesDocument(document).switches };
    } catch (error) {
      console.error("the switches of the stations cannot be used:", (error as Error).message);
      this.file?.setAside(stamp());
      this.loadFailed = true;
    }
  }

  /** As shipped every function of the editor is on: it works only where the station service is set up. */
  view(): StationSwitches {
    return Object.fromEntries(STATION_SWITCHES.map((name) => [name, this.chosen[name] ?? true])) as StationSwitches;
  }

  need(name: StationSwitch): void {
    if (!this.view()[name]) {
      throw new ApiError("INVALID_STATE", `This function of the multiplex editor is switched off: ${name}.`, { reason: "feature_off", feature: name });
    }
  }

  /** Changes what is named and leaves the rest. */
  write(changes: unknown): StationSwitches {
    const entries = isObject(changes) ? Object.entries(changes) : [];
    if (entries.length === 0 || !entries.every(([name, on]) => allowed(name, on))) {
      throw new ApiError("INVALID_SCHEMA", `The switches are ${STATION_SWITCHES.join(", ")}, each true or false.`);
    }
    this.chosen = { ...this.chosen, ...(changes as Partial<StationSwitches>) };
    this.save();
    return this.view();
  }

  document(): StationSwitchesDocument {
    return { version: 1, switches: { ...this.chosen } };
  }

  restore(document: StationSwitchesDocument): void {
    this.chosen = { ...document.switches };
    this.save();
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the switches of the stations cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }
}
