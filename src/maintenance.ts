// =============================================================================
// SYNWAVE - src/maintenance.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The server program itself, for an administrator: information and health, the
// log, a diagnostics bundle without secrets and a restart. Nothing here touches
// the transmitter.
import express, { type Request, type Response, type Router } from "express";
import { statfsSync } from "node:fs";
import { arch, freemem, loadavg, platform, release, totalmem, uptime } from "node:os";
import { refuse } from "./accounts.ts";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { LogBook } from "./logbook.ts";
import type { Identity } from "./security.ts";
import { status, VERSION } from "./status.ts";

/** The exit status of an ordered restart: not zero, so that systemd (Restart=on-failure) starts the service again. */
export const RESTART_EXIT = 75;
/** Time for the answer to leave before the process ends. */
const RESTART_DELAY_MS = 500;
const DIAGNOSTIC_ENTRIES = 100;

export interface Maintenance {
  log: LogBook;
  /** Ends the process so that the service manager starts it again; absent when nothing can do that. */
  restart?: () => void;
  /** Whether the broker answers; absent when no broker is configured. */
  mqttConnected?: () => boolean;
}

function diskOf(folder: string): { free_bytes: number; total_bytes: number } | null {
  if (folder === "") return null;
  try {
    const found = statfsSync(folder);
    return { free_bytes: found.bavail * found.bsize, total_bytes: found.blocks * found.bsize };
  } catch {
    return null;
  }
}

export function systemInfo(api: Api, maintenance: Maintenance): Record<string, unknown> {
  const system = api.system;
  const config = system.config;
  const active = [...system.alarms.values()].filter((alarm) => alarm.active);
  return {
    ...status(),
    simulated: true,
    health: system.simulator.health(),
    active_alarms: active.length,
    critical_alarms: active.filter((alarm) => alarm.severity === "CRITICAL").length,
    node: process.versions.node,
    platform: `${platform()} ${release()}`,
    arch: arch(),
    uptime_s: Math.floor(process.uptime()),
    host_uptime_s: Math.floor(uptime()),
    memory: { process_bytes: process.memoryUsage().rss, free_bytes: freemem(), total_bytes: totalmem() },
    load: loadavg(),
    data: { persisted: config.dataDir !== "", save_failed: system.saveFailed, disk: diskOf(config.dataDir) },
    mqtt: { configured: config.mqttUrl !== "", connected: maintenance.mqttConnected?.() ?? false },
    restart_available: config.restartEnabled && maintenance.restart !== undefined,
  };
}

/** A line of the log as it may leave the machine: no address and none of the configured paths. */
function anonymous(api: Api, line: string): string {
  const config = api.system.config;
  const paths = [config.dataDir, config.securityFile, config.secretKeyFile, config.update.dir, config.update.stateDir];
  return paths.filter(Boolean).reduce((text, path) => text.replaceAll(path, "[path]"), line).replace(/\b([a-z][a-z0-9+.-]*):\/\/\S+/gi, "$1://[removed]");
}

/**
 * Everything needed to look into a problem, safe to hand to somebody else: switches and numbers but no path, address of a broker,
 * key, token or password; who did what is told by role, not by name; the settings in force by name, without their values.
 */
export function diagnostics(api: Api, maintenance: Maintenance): Record<string, unknown> {
  const system = api.system;
  const config = system.config;
  const switches = Object.fromEntries(Object.entries(config)
    .filter((entry): entry is [string, number | boolean] => typeof entry[1] === "number" || typeof entry[1] === "boolean"));
  return {
    format: "synwave-diagnostics/1",
    generated_at: system.clock.wall().toISOString(),
    server: VERSION,
    info: systemInfo(api, maintenance),
    config: {
      ...switches,
      security_file: config.securityFile !== "",
      data_dir: config.dataDir !== "",
      allowed_origins: config.allowedOrigins.length,
      transaction_limits: config.transactionLimits !== null,
      update: {
        upload: config.update.upload, github: config.update.github, simulate: config.update.simulate,
        folder: config.update.dir !== "", public_key: config.update.publicKey !== "",
      },
    },
    config_generation: system.generation,
    setting_names: Object.keys(system.settings).sort(),
    alarms: [...system.alarms.values()].map(({ acknowledged_by, ...alarm }) => ({ ...alarm, acknowledged: acknowledged_by !== undefined })),
    events: system.events.slice(-DIAGNOSTIC_ENTRIES).map(({ payload: _payload, ...event }) => event),
    audit: system.audit.slice(-DIAGNOSTIC_ENTRIES).map(({ timestamp_utc, role, action, target, outcome }) => ({
      timestamp_utc, role, action, outcome, ...(action.startsWith("user.") ? {} : { target }),
    })),
    log: maintenance.log.entries().map((line) => ({ ...line, message: anonymous(api, line.message) })),
  };
}

export function maintenanceRoutes(api: Api, maintenance: Maintenance): Router {
  const router = express.Router();
  const small = express.json({ limit: "4kb" });

  const route = (method: "get" | "post", path: string, action: string, audited: boolean,
    run: (request: Request, response: Response) => unknown) => {
    router[method](path, async (request: Request, response: Response) => {
      let identity: Identity | null = null;
      const audit = (outcome: string) => {
        if (identity !== null && audited) api.system.record({ actor: identity.actor, role: identity.role, action, target: "server", outcome });
      };
      let answer;
      try {
        identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
        if (identity.role !== "administrator") throw new ApiError("PERMISSION_DENIED");
        answer = api.reply(await run(request, response));
        audit("ACCEPTED");
      } catch (thrown) {
        answer = api.refusal(thrown);
        audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
      }
      response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
    });
  };

  route("get", "/", "system.view", false, () => systemInfo(api, maintenance));
  route("get", "/logs", "system.logs", false, () => ({ entries: maintenance.log.entries() }));
  route("get", "/diagnostics", "system.diagnostics", true, () => diagnostics(api, maintenance));
  route("post", "/restart", "system.restart", true, async (request, response) => {
    await new Promise<void>((done, fail) => small(request, response, (error?: unknown) => (error ? fail(new ApiError("INVALID_SCHEMA")) : done())));
    const restart = maintenance.restart;
    if (!api.system.config.restartEnabled) throw refuse("INVALID_STATE", "restart_disabled");
    if (restart === undefined) throw refuse("INVALID_STATE", "restart_unavailable");
    if ((request.body as { confirm?: unknown } | undefined)?.confirm !== true) throw refuse("INVALID_SCHEMA", "confirmation_missing");
    response.once("finish", () => setTimeout(restart, RESTART_DELAY_MS));
    return { restarting: true };
  });
  return router;
}
