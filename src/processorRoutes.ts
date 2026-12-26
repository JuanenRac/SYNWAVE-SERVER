// =============================================================================
// SYNWAVE - src/processorRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// /api/processor: the audio processor, FM and DAB apart. Every role that reads may look; a change needs the permission
// to change the programme and is audited. The meters are also pushed on /ws to who watches a unit. Simulation only:
// nothing here reaches a transmitter.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { featuresOf } from "./equipment.ts";
import { ApiError } from "./errors.ts";
import { configLines, frame, PROCESSOR_CATALOG, unitIdOf, type Band, type Frame, type Unit } from "./processor.ts";
import { isObject } from "./schema.ts";
import { authorise, type Identity } from "./security.ts";

/** How often the meters go to who watches them on /ws. */
export const WATCH_MS = 100;

const bandsOf = (api: Api): Band[] => (["fm", "dab"] as const).filter((band) => featuresOf(api.system.equipment.purpose)[band]);

/** A unit the equipment has; its band may be left out by the factory profile. */
function existing(api: Api, value: unknown): string {
  const known = unitIdOf(value);
  if (known === null) throw new ApiError("NOT_FOUND");
  if (!bandsOf(api).includes(known.band)) {
    throw new ApiError("MODE_NOT_SUPPORTED", "The equipment profile does not include it.", { reason: "not_in_equipment_profile" });
  }
  return known.id;
}

const shown = (unit: Unit) => ({ ...unit, config_lines: unit.band === "fm" ? configLines(unit.values) : [] });

const meters = (api: Api, id: string, seq: number): Frame =>
  frame(api.system.processor.unit(id), api.system.clock.mono(), seq, api.system.clock.wall().toISOString());

/** The meters of one unit of /ws, until another is asked for or null. */
export function processorWatch(api: Api, send: (message: unknown) => void, alive: () => boolean) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let seq = 0;
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const watch = (value: unknown) => {
    stop();
    let id: string;
    try {
      id = existing(api, value);
    } catch {
      return;
    }
    timer = setInterval(() => {
      // a session that ended stops receiving; looked at every five seconds
      if (seq % 50 === 49 && !alive()) return stop();
      send({ type: "processor", frame: meters(api, id, ++seq) });
    }, WATCH_MS);
  };
  return { watch, stop };
}

export function processorRoutes(api: Api): Router {
  const router = express.Router();
  const small = express.json({ limit: "8kb" });
  let seq = 0;
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const limit = (most: number) => rateLimit({
    windowMs: 60_000, limit: most, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const read = (request: Request, response: Response, data: () => unknown) => {
    try {
      authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization, false, true), "read");
      response.status(200).set("Cache-Control", "no-store").json(api.reply(data()).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  };
  const write = async (request: Request, response: Response, action: string, target: string, act: (body: unknown) => unknown) => {
    let identity: Identity;
    try {
      // a PIN session of the screen may change the processor too: it holds the permission of the programme
      identity = api.authenticate(api.clientAddress(request), request.headers.authorization, false, true);
    } catch (thrown) {
      refused(response, thrown);
      return;
    }
    const audit = (outcome: string) => api.system.record({ actor: identity.actor, role: identity.role, action, target, outcome });
    try {
      authorise(api.security, identity, "programme");
      await new Promise<void>((done, fail) => small(request, response, (error?: unknown) =>
        (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
      const data = act(request.body as unknown);
      audit("ACCEPTED");
      response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);
    } catch (thrown) {
      audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
      refused(response, thrown);
    }
  };

  router.get("/", limit(600), (request: Request, response: Response) => read(request, response, () => {
    const bands = bandsOf(api);
    return {
      simulated: true,
      catalog: PROCESSOR_CATALOG,
      units: bands.flatMap((band) => Array.from({ length: PROCESSOR_CATALOG.bands[band].channels },
        (_item, index) => shown(api.system.processor.unit(`${band}:${index + 1}`)))),
      presets: api.system.processor.presets(),
    };
  }));

  router.get("/meters", limit(1200), (request: Request, response: Response) =>
    read(request, response, () => meters(api, existing(api, request.query.unit), ++seq)));

  router.post("/units/:id", limit(600), (request: Request, response: Response) =>
    write(request, response, "processor.unit", unitIdOf(request.params.id)?.id ?? "processor", (body) => {
      const unit = api.system.processor.change(existing(api, request.params.id), body);
      if (isObject(body) && typeof body.on === "boolean") {
        api.system.emit("PROCESSOR_SWITCHED", "INFO", { unit: unit.id, on: unit.on });
      }
      return shown(unit);
    }));

  router.post("/presets", limit(60), (request: Request, response: Response) =>
    write(request, response, "processor.preset", "processor", (body) => api.system.processor.savePreset(body)));

  router.post("/presets/:id/delete", limit(60), (request: Request, response: Response) =>
    write(request, response, "processor.delete", "processor", () => {
      api.system.processor.deletePreset(String(request.params.id));
      return api.system.processor.presets();
    }));

  return router;
}
