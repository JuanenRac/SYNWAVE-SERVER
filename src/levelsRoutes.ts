// =============================================================================
// SYNWAVE - src/levelsRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The levels for meters: GET /api/levels is one look, GET /api/levels/stream is a
// server-sent event stream of 1 to 30 looks a second (docs/API.md). Read only.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { Levels, METER_KINDS, type LevelFrame } from "./levels.ts";
import { authorise } from "./security.ts";

export const RATE_DEFAULT = 25;
export const RATE_MAX = 30;
/** How often a session that is listening is looked at again. */
const RECHECK_MS = 5000;
/** A client that does not read misses frames instead of filling the memory. */
const BUFFER_MAX = 128 * 1024;

/** The frame cut to the kinds and the ids asked for. */
export function filterFrame(frame: LevelFrame, kinds: string[], ids: string[]): LevelFrame {
  if (kinds.length === 0 && ids.length === 0) return frame;
  return { ...frame, meters: frame.meters.filter((meter) => (kinds.length === 0 || kinds.includes(meter.kind)) && (ids.length === 0 || ids.includes(meter.id))) };
}

function queryOf(request: Request) {
  const list = (name: string) => {
    const value = request.query[name];
    if (value === undefined) return [];
    if (typeof value !== "string" || value.length > 1000) throw new ApiError("INVALID_SCHEMA", `${name} is a list separated by commas.`);
    return value.split(",").filter(Boolean);
  };
  const kinds = list("kinds");
  if (kinds.some((kind) => !(METER_KINDS as readonly string[]).includes(kind))) {
    throw new ApiError("INVALID_SCHEMA", `kinds: ${METER_KINDS.join(", ")}.`);
  }
  const raw = request.query.rate;
  const rate = raw === undefined ? RATE_DEFAULT : typeof raw === "string" && /^[0-9]{1,2}$/.test(raw) ? Number(raw) : NaN;
  if (!(rate >= 1 && rate <= RATE_MAX)) throw new ApiError("INVALID_SCHEMA", `rate is a whole number from 1 to ${RATE_MAX}.`);
  return { kinds, ids: list("ids"), rate };
}

export function levelsRoutes(api: Api): Router {
  const router = express.Router();
  const levels = new Levels(api.system);
  let open = 0;
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const limiter = (limit: number) => rateLimit({
    windowMs: 60_000, limit, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const reader = (request: Request) => authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");

  router.get("/", limiter(600), async (request: Request, response: Response) => {
    try {
      reader(request);
      const { kinds, ids } = queryOf(request);
      await levels.ask();
      response.status(200).set("Cache-Control", "no-store").json(api.reply(filterFrame(levels.frame(), kinds, ids)).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  router.get("/stream", limiter(60), (request: Request, response: Response) => {
    try {
      reader(request);
      const { kinds, ids, rate } = queryOf(request);
      const most = api.system.config.levelStreams;
      if (most === 0) throw new ApiError("UNSUPPORTED_CAPABILITY", "The level stream is switched off.", { reason: "level_stream_off" });
      if (open >= most) throw new ApiError("RESOURCE_EXHAUSTED", "Too many level streams are open.", { reason: "level_streams_full" });
      const authorization = request.headers.authorization ?? "";
      open += 1;
      response.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
      response.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ rate_hz: rate })}\n\n`);
      const send = setInterval(() => {
        if (response.writableLength > BUFFER_MAX) return;
        response.write(`event: levels\ndata: ${JSON.stringify(filterFrame(levels.frame(), kinds, ids))}\n\n`);
      }, Math.round(1000 / rate));
      const recheck = setInterval(() => {
        if (!api.stillReads(authorization)) response.destroy();
      }, RECHECK_MS);
      response.on("close", () => {
        open -= 1;
        clearInterval(send);
        clearInterval(recheck);
      });
    } catch (thrown) {
      refused(response, thrown);
    }
  });
  return router;
}
