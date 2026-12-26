// =============================================================================
// SYNWAVE - src/muxControlRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// GET and POST /api/multiplex/control: for who may configure or administer.
// Every order is confirmed and audited.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { MuxControl } from "./muxControl.ts";
import { isObject } from "./schema.ts";
import { permissionsOf, type Identity } from "./security.ts";

const ORDERS = ["label", "programme_type", "announcement", "input", "destination", "reload", "reconfigure"];

export function muxControlRoutes(api: Api): Router {
  const router = express.Router();
  const control = new MuxControl(() => api.system.config.muxControl);
  const small = express.json({ limit: "4kb" });
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const limit = (most: number) => rateLimit({
    windowMs: 60_000, limit: most, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const allowed = (request: Request): Identity => {
    const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
    const permissions = permissionsOf(api.security, identity);
    if (!permissions.configure.includes(identity.role) && !permissions.administer.includes(identity.role)) throw new ApiError("PERMISSION_DENIED");
    return identity;
  };
  const channelOf = (value: unknown): number => {
    if (value === undefined) return 1;
    if (!(value === 1 || value === 2 || value === 3 || value === 4)) throw new ApiError("INVALID_SCHEMA", "channel is 1 to 4.");
    return value;
  };

  router.get("/", limit(120), async (request: Request, response: Response) => {
    try {
      allowed(request);
      const asked = request.query.channel;
      const channel = channelOf(typeof asked === "string" && /^[1-4]$/.test(asked) ? Number(asked) : asked);
      const data = { ...(await control.view(channel)), channels: control.channels() };
      response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  router.post("/", limit(60), async (request: Request, response: Response) => {
    let identity: Identity;
    try {
      identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
    } catch (thrown) {
      refused(response, thrown);
      return;
    }
    let named = "order";
    const audit = (outcome: string) => api.system.record({
      actor: identity.actor, role: identity.role, action: `multiplex.control.${named}`, target: "multiplex", outcome,
    });
    try {
      allowed(request);
      await new Promise<void>((done, fail) => small(request, response, (error?: unknown) =>
        (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
      const body: unknown = request.body;
      if (!isObject(body)) throw new ApiError("INVALID_SCHEMA");
      if (ORDERS.includes(body.order as string)) named = body.order as string;
      const data = await control.order(channelOf(body.channel), body);
      audit("ACCEPTED");
      response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);
    } catch (thrown) {
      audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
      refused(response, thrown);
    }
  });
  return router;
}
