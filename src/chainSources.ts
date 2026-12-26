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
/** Everything a chain service may list in `source_fields`; what it does not list is not handed to it. */
export const SOURCE_FIELDS = [...OPTIONAL_FIELDS, "test_input", "input_backup", "stereo_alarm_after_s", "packets"] as const;
export const PACKETS_MAX = 16;
export const PACKET_ADDRESS_MAX = 1021;
export const BACKUP_SECONDS_MAX = 3600;
export const RATE_MIN = 8000;
export const RATE_MAX = 192_000;
const BACKUP_FIELDS = ["input_backup", "backup_after_s", "backup_return_s"] as const;
const FIELDS = ["subchannel", "codec", "input", "channel_mode", "sbr", "silence_after_s", "tls_verify", ...OPTIONAL_FIELDS,
  ...BACKUP_FIELDS, "stereo_alarm_after_s", "packets"];
const PACKET_SOURCE_FIELDS = ["subchannel", "codec", "packets"];
const SCHEMES = /^(file:|sdp:|http:\/\/|https:\/\/|alsa:|rtp:|test:)./;
/** A test signal of the encoder: a tone (with a frequency of its own or 1000 Hz), a sweep, noise or left and right in turns. */
const TEST_INPUT = /^test:(tone(:([2-9][0-9]|[1-9][0-9]{2,3}|1[0-9]{4}|20000))?|sweep|noise|channels)$/;

const whole = (value: unknown, max: number) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;

/** Why an input is not handed over, or null. */
function inputProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length > INPUT_MAX || !/^[ -~]+$/.test(value) || !SCHEMES.test(value)) {
    return `input is file:, sdp:, http://, https://, alsa:, rtp: or test: followed by up to ${INPUT_MAX} plain characters.`;
  }
  if (value.startsWith("test:")) return TEST_INPUT.test(value) ? null : "a test signal is test:tone, test:tone:HZ (20 to 20000), test:sweep, test:noise or test:channels.";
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

/** dir:FOLDER inside the audio folder of the chain, or udp:ADDRESS:PORT with a data group in each datagram. */
function packetInput(value: unknown): boolean {
  if (typeof value !== "string" || value.length > INPUT_MAX || !/^[ -~]+$/.test(value)) return false;
  if (value.startsWith("dir:")) {
    const name = value.slice(4);
    return name !== "" && !/^[/\\ -]|[\\:]| $/.test(name) && !name.split("/").includes("..");
  }
  const udp = /^udp:((?:[0-9]{1,3}\.){3}[0-9]{1,3}):([0-9]{1,5})$/.exec(value);
  return udp !== null && udp[1]!.split(".").every((part) => Number(part) <= 255) && Number(udp[2]) >= 1 && Number(udp[2]) <= 65535;
}

/** Why the packet addresses of a sub-channel are not handed over, or null. */
function packetsProblem(item: Record<string, unknown>): string | null {
  if (!Object.keys(item).every((name) => PACKET_SOURCE_FIELDS.includes(name))) return `a packets source holds ${PACKET_SOURCE_FIELDS.join(", ")}.`;
  const list = item.packets;
  if (!Array.isArray(list) || list.length < 1 || list.length > PACKETS_MAX) return `packets is a list of 1 to ${PACKETS_MAX} addresses.`;
  const seen = new Set<number>();
  for (const entry of list as unknown[]) {
    if (!isObject(entry) || !Object.keys(entry).every((name) => name === "address" || name === "input")) return "a packet address holds address and input.";
    if (!whole(entry.address, PACKET_ADDRESS_MAX) || entry.address === 0 || seen.has(entry.address as number)) {
      return `address is a number from 1 to ${PACKET_ADDRESS_MAX}, used once.`;
    }
    seen.add(entry.address as number);
    if (!packetInput(entry.input)) return "the input of a packet address is dir:FOLDER (inside the audio folder) or udp:ADDRESS:PORT.";
  }
  return null;
}

/** What the chain service must list in `source_fields` to be handed this source. */
export function sourceNeeds(item: Record<string, unknown>): string[] {
  const needs: string[] = OPTIONAL_FIELDS.filter((name) => item[name] !== undefined);
  const test = (value: unknown) => typeof value === "string" && value.startsWith("test:");
  if (test(item.input) || test(item.input_backup)) needs.push("test_input");
  if (BACKUP_FIELDS.some((name) => item[name] !== undefined)) needs.push("input_backup");
  if (item.stereo_alarm_after_s !== undefined) needs.push("stereo_alarm_after_s");
  if (item.codec === "packets") needs.push("packets");
  return needs;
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
    if (item.codec === "packets") {
      const wrong = packetsProblem(item);
      if (wrong !== null) return where + wrong;
      continue;
    }
    if (!CODECS.includes(item.codec as ChainCodec)) return `${where}codec is aac, mp2 or packets.`;
    if (item.packets !== undefined) return `${where}packets goes with the codec packets.`;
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
    if (item.input_backup !== undefined) {
      const wrong = inputProblem(item.input_backup);
      if (wrong !== null) return `${where}input_backup: ${wrong}`;
    }
    for (const [name, least] of [["backup_after_s", 1], ["backup_return_s", 0]] as const) {
      const value = item[name];
      if (value !== undefined && (item.input_backup === undefined || !whole(value, BACKUP_SECONDS_MAX) || (value as number) < least)) {
        return `${where}${name} is a number from ${least} to ${BACKUP_SECONDS_MAX}, with input_backup.`;
      }
    }
    if (item.stereo_alarm_after_s !== undefined && !whole(item.stereo_alarm_after_s, BACKUP_SECONDS_MAX)) {
      return `${where}stereo_alarm_after_s is a number from 0 (off) to ${BACKUP_SECONDS_MAX}.`;
    }
  }
  return null;
}
