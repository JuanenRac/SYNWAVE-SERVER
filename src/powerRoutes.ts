// =============================================================================
// SYNWAVE - src/powerRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the output level timetable, apart from /api/v1: every role that
// reads may look, the role that configures changes the timetable, the licensed
// limit needs the permission of the level ceiling, and every order is audited.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { authorise } from "./security.ts";
import type { Action } from "./shared.ts";

export function powerRoutes(api: Api): Router {
  const router = express.Router();
  const body = express.json({ limit: "32kb" });
  const orders = rateLimit({
    windowMs: 60_000, limit: 30, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  // Looking is limited too, well above what a page that asks every few seconds needs.
  const reads = rateLimit({
    windowMs: 60_000, limit: 240, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const send = (response: Response, data: unknown) => response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);

  router.get("/timetable", reads, (request: Request, response: Response) => {
    try {
      authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");
      send(response, api.system.power.view());
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  const order = (path: string, permission: Action, action: string, run: (given: Record<string, unknown>) => unknown) => {
    router.post(path, orders, async (request: Request, response: Response) => {
      try {
        const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
        authorise(api.security, identity, permission);
        await new Promise<void>((done, fail) => body(request, response, (error?: unknown) =>
          (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
        if (!isObject(request.body)) throw new ApiError("INVALID_SCHEMA");
        const audit = (outcome: string) => api.system.record({ actor: identity.actor, role: identity.role, action, target: "transmitter", outcome });
        try {
          const data = run(request.body);
          audit("ACCEPTED");
          send(response, data);
        } catch (thrown) {
          audit(String((thrown as ApiError).code ?? "INTERNAL_FAULT"));
          throw thrown;
        }
      } catch (thrown) {
        refused(response, thrown);
      }
    });
  };

  order("/timetable", "configure", "power.timetable", (given) => api.system.power.replace(given.base_revision, given.timetable));
  order("/limit", "level_ceiling", "power.limit", (given) => api.system.power.setLimit(given.base_revision, given.max_level_db));
  return router;
}
