// =============================================================================
// SYNWAVE - src/audioPoints.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The points of the audio path where one can look (meters) and listen: for a streaming station what arrives, what goes
// into the encoder and what comes out of it; for a unit of the audio processor its input and its output. A point is
// `simulated` unless the station service measures and hands over that very audio. Listening is off as shipped.
import { JsonFile } from "./store.ts";
import { isObject } from "./schema.ts";
import { ApiError } from "./errors.ts";

export const POINTS = ["stream", "encoder_in", "encoder_out", "processor_in", "processor_out"] as const;
export type Point = (typeof POINTS)[number];

export interface PointView { point: Point; simulated: boolean }
export interface AudioSource { id: string; kind: "station" | "processor"; name: string; points: PointView[] }
export interface Level { point: Point; simulated: boolean; peak_dbfs: [number, number] | null; rms_dbfs: [number, number] | null }

/** What the station service says of one station, as far as it matters here. */
export interface StationAudio { id: number; name: string; leveller: string }

/** The stations whose audio passes through the service of this computer: an external encoder's does not. */
export function stationsOf(report: unknown): StationAudio[] {
  const list = isObject(report) && Array.isArray(report.stations) ? report.stations : [];
  return list.filter((one): one is Record<string, unknown> => isObject(one) && Number.isInteger(one.id) && one.enabled !== false &&
    (one.external_encoder ?? "") === "").map((one) => ({
    id: one.id as number, name: String(one.name ?? one.label ?? one.id).slice(0, 64), leveller: String(one.leveller_in_use ?? ""),
  }));
}

/** The service hands over the audio after its loudness leveller, the one that goes into the encoder. */
export const stationSource = (station: StationAudio): AudioSource => ({
  id: `station:${station.id}`, kind: "station", name: station.name,
  points: [
    // without a leveller what arrives is what goes into the encoder
    { point: "stream", simulated: station.leveller !== "" },
    { point: "encoder_in", simulated: false },
    { point: "encoder_out", simulated: true },
  ],
});

export const processorSource = (id: string): AudioSource => ({
  id, kind: "processor", name: id,
  points: [{ point: "processor_in", simulated: true }, { point: "processor_out", simulated: true }],
});

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const pair = (left: unknown, right: unknown): [number, number] | null => {
  const a = number(left), b = number(right);
  return a === null || b === null ? null : [a, b];
};

/** The levels of one station in the answer of GET /levels of the service; null without sound. */
export function stationLevels(report: unknown, id: number): { peak: [number, number] | null; rms: [number, number] | null } {
  const list = isObject(report) && Array.isArray(report.stations) ? report.stations : [];
  const found = list.find((one) => isObject(one) && one.id === id);
  const levels = isObject(found) && isObject(found.levels) ? found.levels : {};
  return { peak: pair(levels.peak_l, levels.peak_r), rms: pair(levels.rms_l, levels.rms_r) };
}

/** A made up coded and decoded sound: what goes in, with the peaks a codec rounds off. */
export function decodedOf(levels: { peak: [number, number] | null; rms: [number, number] | null }) {
  const shift = (values: [number, number] | null, by: number): [number, number] | null =>
    values === null ? null : [Math.round((values[0] + by) * 10) / 10, Math.round((values[1] + by) * 10) / 10];
  return { peak: shift(levels.peak, -0.6), rms: shift(levels.rms, -0.2) };
}

export const SAMPLE_RATE = 48_000;
const NOTES_HZ = [220, 277.18, 329.63, 440, 329.63, 277.18];
/** Where each point starts in the made up tune, so that two points do not sound the same. */
const SHIFT: Record<Point, number> = { stream: 0, encoder_in: 1, encoder_out: 2, processor_in: 3, processor_out: 4 };

/** Simulated sound: 16 bit, two channels, a plain tune at the level of the point. `from` is the first sample. */
export function toneChunk(point: Point, rmsDb: number, from: number, samples: number): Buffer {
  const out = Buffer.alloc(samples * 4);
  const amplitude = Math.min(0.9, 10 ** (Math.min(-3, Math.max(-60, rmsDb)) / 20) * Math.SQRT2);
  for (let index = 0; index < samples; index += 1) {
    const at = from + index;
    const step = Math.floor(at / (SAMPLE_RATE / 2));
    const hz = NOTES_HZ[(step + SHIFT[point]) % NOTES_HZ.length]!;
    const within = (at % (SAMPLE_RATE / 2)) / (SAMPLE_RATE / 2);
    const envelope = Math.min(1, within * 40, (1 - within) * 40);
    const value = Math.sin((2 * Math.PI * hz * at) / SAMPLE_RATE) * amplitude * envelope;
    // a codec keeps less of the top: no second partial after it
    const second = point === "encoder_out" ? 0 : Math.sin((4 * Math.PI * hz * at) / SAMPLE_RATE) * amplitude * envelope * 0.2;
    const sample = Math.round(Math.max(-1, Math.min(1, value + second)) * 32767);
    out.writeInt16LE(sample, index * 4);
    out.writeInt16LE(sample, index * 4 + 2);
  }
  return out;
}

/** The one switch of the listening points, kept in audio-listen.json of the data folder. Off as shipped. */
export class AudioListenStore {
  private readonly file: JsonFile | null;
  private on = false;
  loadFailed = false;
  saveFailed = false;

  constructor(dataDir: string, stamp: () => number) {
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "audio-listen.json");
    try {
      const document = this.file?.read() ?? null;
      if (document !== null) {
        if (!isObject(document) || document.version !== 1 || typeof document.listen !== "boolean") throw new Error("not understood");
        this.on = document.listen;
      }
    } catch (error) {
      console.error("the audio listening file cannot be used:", (error as Error).message);
      this.file?.setAside(stamp());
      this.loadFailed = true;
    }
  }

  get listen(): boolean {
    return this.on;
  }

  set(body: unknown): void {
    if (!isObject(body) || Object.keys(body).length !== 1 || typeof body.listen !== "boolean") throw new ApiError("INVALID_SCHEMA", "The change names listen.");
    this.on = body.listen;
    try {
      this.file?.write({ version: 1, listen: this.on });
      this.saveFailed = false;
    } catch {
      this.saveFailed = true;
    }
  }
}
