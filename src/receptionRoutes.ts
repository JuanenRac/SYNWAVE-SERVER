// =============================================================================
// SYNWAVE - src/receptionRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The EDI reception of this computer: every role that reads may look; its
// switches need the role that configures or administers, and each is audited.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { seesAddresses } from "./privacy.ts";
import { authorise, permissionsOf, type Identity } from "./security.ts";

export function receptionRoutes(api: Api): Router {
  const router = express.Router();
  const small = express.json({ limit: "1kb" });
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const limiter = (limit: number) => rateLimit({
    windowMs: 60_000, limit, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  /** The groups the services are sent to are left out for who may only read. */
  const shown = (identity: Identity, view: Awaited<ReturnType<Api["system"]["reception"]["view"]>>) =>
    (seesAddresses(api.security, identity) || view.reading === null ? view :
      { ...view, reading: { ...view.reading, services: view.reading.services.map((item) => ({ ...item, address: null })) } });

  router.get("/", limiter(600), async (request: Request, response: Response) => {
    try {
      const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
      authorise(api.security, identity, "read");
      response.status(200).set("Cache-Control", "no-store").json(api.reply(shown(identity, await api.system.reception.view())).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  router.post("/switch", limiter(60), async (request: Request, response: Response) => {
    let identity: Identity | null = null;
    const audit = (outcome: string) => {
      if (identity !== null) api.system.record({ actor: identity.actor, role: identity.role, action: "reception.switch", target: "reception", outcome });
    };
    try {
      identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
      const permissions = permissionsOf(api.security, identity);
      if (!permissions.configure.includes(identity.role) && !permissions.administer.includes(identity.role)) throw new ApiError("PERMISSION_DENIED");
      await new Promise<void>((done, fail) => small(request, response, (error?: unknown) => (error ? fail(new ApiError("INVALID_SCHEMA")) : done())));
      const view = await api.system.reception.switch(request.body);
      audit("ACCEPTED");
      response.status(200).set("Cache-Control", "no-store").json(api.reply(view).body);
    } catch (thrown) {
      audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
      refused(response, thrown);
    }
  });
  return router;
}
