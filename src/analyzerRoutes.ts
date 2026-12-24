// =============================================================================
// SYNWAVE - src/analyzerRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The one order for the RF analyzer, apart from /api/v1 like the routes of the
// stations: where its receiver listens. Reception only. It needs the role that
// configures or administers, and every order is audited.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { permissionsOf, type Identity } from "./security.ts";

const KEYS = ["frequency_hz", "sample_rate_hz", "gain_db"];
const ORDERS_PER_MINUTE = 60;

function changesOf(body: unknown): Record<string, number> {
  if (!isObject(body)) throw new ApiError("INVALID_SCHEMA");
  const entries = Object.entries(body);
  if (entries.length === 0 || !entries.every(([key, value]) => KEYS.includes(key) && typeof value === "number" && Number.isFinite(value))) {
    throw new ApiError("INVALID_SCHEMA", `One or more of ${KEYS.join(", ")}, as numbers, and nothing else.`);
  }
  return Object.fromEntries(entries) as Record<string, number>;
}

export function analyzerRoutes(api: Api): Router {
  const router = express.Router();
  const small = express.json({ limit: "1kb" });
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const orders = rateLimit({
    windowMs: 60_000, limit: ORDERS_PER_MINUTE, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });

  router.post("/tuning", orders, async (request: Request, response: Response) => {
    let identity: Identity;
    try {
      identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
    } catch (thrown) {
      refused(response, thrown);
      return;
    }
    const audit = (outcome: string) =>
      api.system.record({ actor: identity.actor, role: identity.role, action: "analyzer.tune", target: "analyzer", outcome });
    try {
      const permissions = permissionsOf(api.security, identity);
      // The maintenance account also tunes: it only moves where the receiver listens. Not from the screen.
      const maintenance = identity.role === "service" && identity.screen !== true && identity.panel !== true;
      if (!maintenance && !permissions.configure.includes(identity.role) && !permissions.administer.includes(identity.role)) {
        throw new ApiError("PERMISSION_DENIED");
      }
      // The body is read only once the order is allowed.
      await new Promise<void>((done, fail) => small(request, response, (error?: unknown) =>
        (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
      const tuning = await api.system.analyzer.tune(changesOf(request.body));
      audit("ACCEPTED");
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ tuning }).body);
    } catch (thrown) {
      audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
      refused(response, thrown);
    }
  });
  return router;
}
