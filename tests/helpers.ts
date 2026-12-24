// =============================================================================
// SYNWAVE - tests/helpers.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { Api, type Response } from "../src/api.ts";
import { loadConfig } from "../src/config.ts";
import { ROLES, type Role } from "../src/contract.ts";
import { parseSecurity } from "../src/security.ts";
import type { Fault } from "../src/simulator.ts";
import { System } from "../src/system.ts";

/** Made up for each run: no token is written anywhere. */
export const TOKENS = Object.fromEntries(ROLES.map((role) => [role, randomUUID()])) as Record<Role, string>;

export function securityDocument() {
  return {
    tokens: ROLES.map((role) => ({ actor: `${role}-1`, role, token_sha256: createHash("sha256").update(TOKENS[role]).digest("hex") })),
  };
}

const built: System[] = [];

/** Removes a data folder; the databases opened in it are closed first, which some systems need. */
export function removeFolder(folder: string): void {
  for (const system of built) if (system.config.dataDir.startsWith(folder)) system.closeDatabase();
  rmSync(folder, { recursive: true, force: true });
}

/** Notes a system made by a test itself, so that removeFolder() closes it too. */
export const keep = (system: System): System => (built.push(system), system);

export function build(env: Record<string, string> = {}) {
  let now = 0;
  const start = Date.parse("2000-01-01T00:00:00Z");
  const clock = { mono: () => now, wall: () => new Date(start + now) };
  const system = new System(loadConfig({ SYNWAVE_SIMULATOR_CONTROL: "1", ...env }), clock);
  built.push(system);
  const api = new Api(system, parseSecurity(securityDocument()));

  const get = (url: string, role: Role = "viewer") =>
    api.handle({ method: "GET", url, authorization: `Bearer ${TOKENS[role]}`, address: "local" });

  const command = (role: Role, action: string, target: string, parameters?: Record<string, unknown>, id: string = randomUUID()) => ({
    command_id: id, actor: `${role}-1`, target, action, timestamp_utc: clock.wall().toISOString(),
    ...(parameters === undefined ? {} : { parameters }),
  });

  const post = (url: string, role: Role, body: unknown, address = "local") =>
    api.handle({ method: "POST", url, authorization: `Bearer ${TOKENS[role]}`, body, address });

  /** Lets time pass, taking a reading as the running server would. */
  const advance = (ms: number) => {
    now += ms;
    system.tick();
  };

  const fault = (name: Fault, active = true) =>
    post("/api/v1/sim/faults", "engineer", command("engineer", "sim.fault", "simulator", { fault: name, active }));

  const create = (txn: string, settings: Record<string, unknown> = { alpha: 1, beta: "two" }, base = system.generation) =>
    post("/api/v1/config-transactions", "engineer", command("engineer", "config.create", "config", { txn_id: txn, base_generation: base, settings }));

  const step = (txn: string, name: string) =>
    post(`/api/v1/config-transactions/${txn}/${name}`, "engineer", command("engineer", `config.${name}`, txn));

  const prepared = (txn: string) => {
    create(txn);
    step(txn, "stage");
    step(txn, "validate");
    return step(txn, "prepare");
  };

  return { system, api, clock, get, post, command, advance, fault, create, step, prepared };
}

// The answers are plain JSON; these read the parts the tests look at.
export const data = (response: Response) => response.body.data as Record<string, any>;
export const resource = (response: Response) => data(response).resource as Record<string, any>;
export const error = (response: Response) => response.body.error as Record<string, any>;
