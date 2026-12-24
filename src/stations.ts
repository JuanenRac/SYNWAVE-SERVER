// =============================================================================
// SYNWAVE - src/stations.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The link to the DAB+ streaming station service of this computer
// (synwave_stations.py of SYNWAVE-MUX): a loopback address and a key in a
// file. Off until both are named. Nothing is transmitted.
import { readFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { ApiError } from "./errors.ts";

export interface StationsConfig {
  /** Empty: off. */
  url: string;
  tokenFile: string;
}

export const LOGO_MAX = 2 * 1024 * 1024;
const ANSWER_MAX = 4 * 1024 * 1024;

export function stationsConfigFrom(env: Record<string, string | undefined>): StationsConfig {
  const url = env.SYNWAVE_STATIONS_URL ?? "";
  const tokenFile = env.SYNWAVE_STATIONS_TOKEN_FILE ?? "";
  if (url === "") return { url, tokenFile };
  let found: URL;
  try {
    found = new URL(url);
  } catch {
    throw new Error("SYNWAVE_STATIONS_URL must be an address");
  }
  if (found.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(found.hostname)) {
    throw new Error("SYNWAVE_STATIONS_URL must be plain HTTP on this computer");
  }
  if (tokenFile === "") throw new Error("SYNWAVE_STATIONS_URL needs SYNWAVE_STATIONS_TOKEN_FILE");
  return { url, tokenFile };
}

const unreachable = () => new ApiError("BUSY", "The station service does not answer.", { reason: "stations_not_answering" });

/** Opens one request to the service; the caller reads the answer. */
export function openStations(
  config: StationsConfig, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: Buffer, timeoutMs = 10_000,
): Promise<IncomingMessage> {
  if (config.url === "") {
    throw new ApiError("INVALID_STATE", "The streaming stations are not set up on this server.", { reason: "stations_not_enabled" });
  }
  let key: string;
  try {
    key = readFileSync(config.tokenFile, "utf8").trim();
  } catch {
    throw unreachable();
  }
  return new Promise((done, fail) => {
    const sent = request(new URL(path, config.url), {
      method, timeout: timeoutMs,
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }) },
    }, done);
    sent.on("timeout", () => sent.destroy(new Error("timeout")));
    sent.on("error", () => fail(unreachable()));
    sent.end(body);
  });
}

export async function readAnswer(answer: IncomingMessage): Promise<Buffer> {
  const pieces: Buffer[] = [];
  let size = 0;
  try {
    for await (const piece of answer) {
      size += (piece as Buffer).length;
      if (size > ANSWER_MAX) throw new Error("too large");
      pieces.push(piece as Buffer);
    }
  } catch {
    answer.destroy();
    throw unreachable();
  }
  return Buffer.concat(pieces);
}

/** A request with a JSON answer. What the service refuses is refused with its field and reason. */
export async function askStations(
  config: StationsConfig, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: Buffer,
): Promise<Record<string, unknown>> {
  const answer = await openStations(config, method, path, body);
  const raw = await readAnswer(answer);
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
  } catch {
    throw unreachable();
  }
  const status = answer.statusCode ?? 502;
  if (status < 300) return value;
  if (status === 404) throw new ApiError("NOT_FOUND");
  if (status === 400) {
    // The code and its numbers let a client say the reason in its own language.
    throw new ApiError("INVALID_SCHEMA", String(value.message ?? "The station was not accepted."), {
      reason: "station_not_accepted", field: String(value.field ?? ""), code: String(value.code ?? "invalid"),
      params: typeof value.params === "object" && value.params !== null ? value.params : {},
    });
  }
  throw unreachable();
}
