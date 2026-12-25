// =============================================================================
// SYNWAVE - src/pairingRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the pairing by QR and of the discovery switch, apart from /api/v1
// like the other routes of the machine. Only an administrator switches them and
// makes codes; reading a code needs no session, because a new phone has none.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { cleanOrigin } from "./pairing.ts";
import { isObject } from "./schema.ts";
import type { Identity } from "./security.ts";

/** Reads of a code each address may try in a minute. */
export const PAIRING_TRIES_PER_MINUTE = 10;

export function pairingRoutes(api: Api): Router {
  const router = express.Router();
  const small = express.json({ limit: "4kb" });
  const answer = (response: Response, data: unknown) => {
    response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);
  };
  const refused = (response: Response, thrown: unknown) => {
    const refusal = api.refusal(thrown);
    response.status(refusal.status).set("Cache-Control", "no-store").json(refusal.body);
  };
  const limiter = (limit: number) => rateLimit({
    windowMs: 60_000, limit, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const administrator = (request: Request): Identity => {
    const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
    if (identity.role !== "administrator" || identity.panel === true || identity.screen === true) throw new ApiError("PERMISSION_DENIED");
    return identity;
  };

  const order = (path: string, action: string, carry: (sent: unknown, request: Request) => unknown) =>
    router.post(path, limiter(30), async (request: Request, response: Response) => {
      let identity: Identity | null = null;
      const audit = (outcome: string) => {
        if (identity !== null) api.system.record({ actor: identity.actor, role: identity.role, action, target: "pairing", outcome });
      };
      try {
        identity = administrator(request);
        await new Promise<void>((done, fail) => small(request, response, (error?: unknown) =>
          (error ? fail(new ApiError("INVALID_SCHEMA")) : done())));
        const data = carry(request.body, request);
        audit("ACCEPTED");
        answer(response, data);
      } catch (thrown) {
        audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
        refused(response, thrown);
      }
    });

  router.get("/settings", limiter(120), (request: Request, response: Response) => {
    try {
      administrator(request);
      answer(response, api.system.pairing.view());
    } catch (thrown) {
      refused(response, thrown);
    }
  });
  order("/settings", "pairing.settings", (sent) => api.system.pairing.write(sent));
  order("/code", "pairing.code", (sent, request) => {
    if (!isObject(sent) || Object.keys(sent).some((key) => key !== "origin")) throw new ApiError("INVALID_SCHEMA", "origin, and nothing else.");
    const origin = cleanOrigin(sent.origin ?? `https://${request.headers.host ?? ""}`);
    if (origin === null) throw new ApiError("INVALID_SCHEMA", "origin is https://host[:port].", { reason: "origin_not_https" });
    return api.system.pairing.make(origin);
  });

  // No session: the phone has none yet. Nothing secret is in the code or in the answer and it opens no session.
  router.get("/:code", limiter(PAIRING_TRIES_PER_MINUTE), (request: Request, response: Response) => {
    try {
      const facts = api.system.pairing.take(String(request.params.code));
      api.system.record({ actor: "phone", role: "none", action: "pairing.used", target: "pairing", outcome: "ACCEPTED" });
      answer(response, facts);
    } catch (thrown) {
      refused(response, thrown);
    }
  });
  return router;
}
