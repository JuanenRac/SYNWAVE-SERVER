// =============================================================================
// SYNWAVE - src/serverSettingsRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// GET and PUT /api/admin/settings, for an administrator only. A PIN session of
// the screen and the token of the screen do not reach them. Every change, and
// every refused one, is written to the audit.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import type { Identity } from "./security.ts";
import type { ServerSettings } from "./serverSettings.ts";
import { isObject } from "./schema.ts";

export function serverSettingsRoutes(api: Api, settings: ServerSettings): Router {
  const router = express.Router();
  const small = express.json({ limit: "16kb" });

  const handle = (write: boolean) => async (request: Request, response: Response) => {
    let identity: Identity | null = null;
    const record = (target: string, outcome: string, reason?: string) => {
      if (identity === null || !write) return;
      api.system.record({
        actor: identity.actor, role: identity.role, action: "server_settings.write", target, outcome, ...(reason === undefined ? {} : { reason }),
      });
    };
    let answer;
    try {
      identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
      if (identity.role !== "administrator" || identity.panel === true) throw new ApiError("PERMISSION_DENIED");
      if (write) {
        await new Promise<void>((done, fail) => small(request, response, (error?: unknown) =>
          (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
        const body = request.body as unknown;
        for (const { key, from, to } of settings.change(isObject(body) ? body.changes : undefined)) record(key, "ACCEPTED", `${from} -> ${to}`);
      }
      answer = api.reply(settings.view());
    } catch (thrown) {
      answer = api.refusal(thrown);
      const failure = thrown as ApiError;
      record(String(failure.details?.key ?? "server"), String(failure.details?.reason ?? failure.code ?? "INTERNAL_FAULT"));
    }
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };

  const limiter = rateLimit({
    windowMs: 60_000, limit: 120, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => {
      const answer = api.refusal(new ApiError("RATE_LIMITED"));
      response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
    },
  });
  router.get("/", limiter, handle(false));
  router.put("/", limiter, handle(true));
  return router;
}
