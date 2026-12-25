// =============================================================================
// SYNWAVE - src/chainSources.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The audio sources of the DAB chain chosen from a client: the shape that may be
// handed to the chain service in its apply file. The service checks every value
// again (and keeps files inside its audio folder); nothing here opens an input.
import { isObject } from "./schema.ts";

export const SOURCES_MAX = 64;
export const INPUT_MAX = 800;
export const CODECS = ["aac", "mp2"] as const;
export type ChainCodec = (typeof CODECS)[number];
export const CHANNEL_MODES: Record<ChainCodec, readonly string[]> = {
  aac: ["auto", "mono", "stereo", "joint_stereo", "parametric_stereo"],
  mp2: ["auto", "mono", "stereo", "joint_stereo", "dual_mono"],
};
/** Fields a chain service takes only when it says so (`source_fields` of its apply report). */
export const OPTIONAL_FIELDS = ["psy_model", "resample", "input_rate"] as const;
export const PSY_MODELS = ["improved", "classic", "tuned"] as const;
export const RATE_MIN = 8000;
export const RATE_MAX = 192_000;
const FIELDS = ["subchannel", "codec", "input", "channel_mode", "sbr", "silence_after_s", "tls_verify", ...OPTIONAL_FIELDS];
const SCHEMES = /^(file:|sdp:|http:\/\/|https:\/\/|alsa:|rtp:)./;

const whole = (value: unknown, max: number) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;

/** Why an input is not handed over, or null. */
function inputProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length > INPUT_MAX || !/^[ -~]+$/.test(value) || !SCHEMES.test(value)) {
    return `input is file:, sdp:, http://, https://, alsa: or rtp: followed by up to ${INPUT_MAX} plain characters.`;
  }
  const rest = value.slice(value.indexOf(":") + 1);
  if (value.startsWith("file:") || value.startsWith("sdp:")) {
    // Only a name inside the audio folder of the service: no way up and nothing that reads as an option.
    return /^[/\\ -]|[\\:]| $/.test(rest) || rest.split("/").includes("..") ? "a file is named inside the audio folder of the chain service." : null;
  }
  if (value.startsWith("http")) {
    if (/[ "\\<>`{}|]/.test(value)) return "write spaces and other characters of an address as %XX.";
    if (rest.slice(2).split(/[/?#]/)[0]?.includes("@") === true) return "an address with a user name or password is not taken.";
  }
  return rest.startsWith("-") ? "an input does not start with a dash." : null;
}

/** Why the list is not handed over, or null. */
export function sourcesProblem(value: unknown): string | null {
  if (!Array.isArray(value) || value.length > SOURCES_MAX) return `sources is a list of at most ${SOURCES_MAX}.`;
  const seen = new Set<number>();
  for (const item of value as unknown[]) {
    if (!isObject(item) || !Object.keys(item).every((name) => FIELDS.includes(name))) return `sources: each holds ${FIELDS.join(", ")}.`;
    if (!whole(item.subchannel, 63) || seen.has(item.subchannel as number)) return "sources: subchannel is a number from 0 to 63, used once.";
    seen.add(item.subchannel as number);
    const where = `sources, sub-channel ${String(item.subchannel)}: `;
    if (!CODECS.includes(item.codec as ChainCodec)) return `${where}codec is aac or mp2.`;
    const codec = item.codec as ChainCodec;
    const problem = inputProblem(item.input);
    if (problem !== null) return where + problem;
    if (item.channel_mode !== undefined && !CHANNEL_MODES[codec].includes(item.channel_mode as string)) {
      return `${where}channel_mode of ${codec} is one of ${CHANNEL_MODES[codec].join(", ")}.`;
    }
    if (item.sbr !== undefined && (codec !== "aac" || typeof item.sbr !== "boolean")) return `${where}sbr is true or false, with aac.`;
    if (item.tls_verify !== undefined && (!/^https?:/.test(item.input as string) || typeof item.tls_verify !== "boolean")) {
      return `${where}tls_verify is true or false, with an http:// or https:// address.`;
    }
    if (item.psy_model !== undefined && !(PSY_MODELS as readonly unknown[]).includes(item.psy_model)) {
      return `${where}psy_model is one of ${PSY_MODELS.join(", ")}.`;
    }
    if (item.resample !== undefined && (typeof item.resample !== "boolean" || !(item.input as string).startsWith("file:"))) {
      return `${where}resample is true or false, with a file: input.`;
    }
    if (item.input_rate !== undefined && (item.resample !== true || !whole(item.input_rate, RATE_MAX) || (item.input_rate as number) < RATE_MIN)) {
      return `${where}input_rate is a number from ${RATE_MIN} to ${RATE_MAX}, for a raw file with resample on.`;
    }
    if (item.silence_after_s !== undefined && !whole(item.silence_after_s, 3600)) return `${where}silence_after_s is a number from 0 to 3600.`;
  }
  return null;
}
