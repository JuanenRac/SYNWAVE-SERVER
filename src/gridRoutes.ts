// =============================================================================
// SYNWAVE - src/gridRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the single grid, apart from /api/v1: every role that reads may
// look, preview and ask for a proposal from the earlier timetables; the role that
// configures changes it, and every order is audited.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { GRID_PREVIEW_DAYS_MAX } from "./grid.ts";
import { importGrid } from "./gridImport.ts";
import { isObject } from "./schema.ts";
import { authorise } from "./security.ts";

export function gridRoutes(api: Api): Router {
  const router = express.Router();
  // A whole grid is larger than any other command.
  const body = express.json({ limit: "256kb" });
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const limited = (limit: number) => rateLimit({
    windowMs: 60_000, limit, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const orders = limited(30);
  // Looking is limited too, well above what a page that asks every few seconds needs.
  const reads = limited(240);
  const send = (response: Response, data: unknown) => response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);
  const presets = () => api.system.rds.settings.presets.map((preset) => preset.name);

  const look = (path: string, run: (request: Request) => unknown) => {
    router.get(path, reads, (request: Request, response: Response) => {
      try {
        authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");
        send(response, run(request));
      } catch (thrown) {
        refused(response, thrown);
      }
    });
  };

  look("/", () => api.system.grid.view(presets()));
  look("/preview", (request) => {
    const { from, days = "7" } = request.query;
    if (typeof days !== "string" || !/^[0-9]{1,2}$/.test(days) || Number(days) < 1 || Number(days) > GRID_PREVIEW_DAYS_MAX) {
      throw new ApiError("INVALID_SCHEMA", `days must be a whole number from 1 to ${GRID_PREVIEW_DAYS_MAX}.`);
    }
    const start = from === undefined ? api.system.clock.wall().getTime() : typeof from === "string" ? Date.parse(from) : Number.NaN;
    // The calendar of the grid ends with 2099.
    if (!(start >= Date.UTC(2000, 0, 1) && start < Date.UTC(2100, 0, 1))) throw new ApiError("INVALID_SCHEMA", "from must be a date from 2000 to 2099.");
    return api.system.grid.preview(start, Number(days));
  });
  look("/import", () => ({
    revision: api.system.grid.revision,
    ...importGrid({
      programme: api.system.programme.timetable, override: api.system.programme.override !== null,
      rds: api.system.rds.settings, power: api.system.power.view().timetable,
    }),
  }));

  router.post("/", orders, async (request: Request, response: Response) => {
    try {
      const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
      authorise(api.security, identity, "configure");
      await new Promise<void>((done, fail) => body(request, response, (error?: unknown) =>
        (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
      if (!isObject(request.body)) throw new ApiError("INVALID_SCHEMA");
      const audit = (outcome: string) => api.system.record({ actor: identity.actor, role: identity.role, action: "grid.write", target: "programme", outcome });
      try {
        api.system.grid.replace(request.body.base_revision, request.body.grid, { presets: presets(), limit: api.system.power.limit });
        audit("ACCEPTED");
        send(response, api.system.grid.view(presets()));
      } catch (thrown) {
        audit(String((thrown as ApiError).code ?? "INTERNAL_FAULT"));
        throw thrown;
      }
    } catch (thrown) {
      refused(response, thrown);
    }
  });
  return router;
}
