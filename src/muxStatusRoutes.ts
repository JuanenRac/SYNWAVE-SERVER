// =============================================================================
// SYNWAVE - src/muxStatusRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// GET /api/mux-status: every role that reads may look. It changes nothing.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { MuxStatus } from "./muxStatus.ts";
import { authorise } from "./security.ts";

export function muxStatusRoutes(api: Api): Router {
  const router = express.Router();
  const status = new MuxStatus(api.system);
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const reads = rateLimit({
    windowMs: 60_000, limit: 600, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  router.get("/", reads, async (request: Request, response: Response) => {
    try {
      authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");
      response.status(200).set("Cache-Control", "no-store").json(api.reply(await status.view()).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });
  return router;
}
