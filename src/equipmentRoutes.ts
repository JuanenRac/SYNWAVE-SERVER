// =============================================================================
// SYNWAVE - src/equipmentRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// /api/continuity, /api/recorder and /api/blackbox. No route here arms,
// activates or mutes anything. Orders and downloads are written to the audit.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { captureFile, captures, keepCapture } from "./blackbox.ts";
import { parsePeerReport } from "./continuity.ts";
import { ApiError } from "./errors.ts";
import { streamOf, timeOf } from "./recorder.ts";
import { isObject } from "./schema.ts";
import { permissionsOf, type Action, type Identity } from "./security.ts";

function refused(api: Api, response: Response, thrown: unknown): void {
  const answer = api.refusal(thrown);
  response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
}

/** What a set of routes needs: who asks, the limit of requests, the body and the audit of an order. */
function toolsFor(api: Api, target: string) {
  const small = express.json({ limit: "4kb" });
  const limit = (most: number) => rateLimit({
    windowMs: 60_000, limit: most, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(api, response, new ApiError("RATE_LIMITED")),
  });
  const who = (request: Request): Identity => api.authenticate(api.clientAddress(request), request.headers.authorization);
  const need = (identity: Identity, ...any: Action[]) => {
    const permissions = permissionsOf(api.security, identity);
    if (!any.some((action) => permissions[action].includes(identity.role))) throw new ApiError("PERMISSION_DENIED");
  };
  const record = (identity: { actor: string; role: Identity["role"] }, action: string, on: string, outcome: string) =>
    api.system.record({ actor: identity.actor, role: identity.role, action, target: on, outcome });
  const answer = (response: Response, data: unknown) => {
    response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);
  };
  const read = (request: Request, response: Response) => new Promise<Record<string, unknown>>((done, fail) =>
    small(request, response, (error?: unknown) => {
      if (error) fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA"));
      else done(isObject(request.body) ? request.body : {});
    }));
  const get = (run: (request: Request, identity: Identity) => unknown, ...any: Action[]) =>
    async (request: Request, response: Response) => {
      try {
        const identity = who(request);
        need(identity, ...any);
        answer(response, await run(request, identity));
      } catch (thrown) {
        refused(api, response, thrown);
      }
    };
  /** An order of a person: authorised, run and written to the audit, accepted or not. */
  const post = (action: string, on: (request: Request) => string, run: (request: Request, fields: Record<string, unknown>) => unknown, ...any: Action[]) =>
    async (request: Request, response: Response) => {
      let identity: Identity;
      try {
        identity = who(request);
      } catch (thrown) {
        refused(api, response, thrown);
        return;
      }
      try {
        need(identity, ...any);
        const data = await run(request, await read(request, response));
        record(identity, action, on(request) || target, "ACCEPTED");
        answer(response, data);
      } catch (thrown) {
        const failure = thrown as ApiError;
        record(identity, action, on(request) || target, String(failure.details?.reason ?? failure.code ?? "INTERNAL_FAULT"));
        refused(api, response, thrown);
      }
    };
  const download = (action: string, find: (request: Request) => { root: string; name: string }, ...any: Action[]) =>
    (request: Request, response: Response) => {
      try {
        const identity = who(request);
        need(identity, ...any);
        const { root, name } = find(request);
        record(identity, action, name, "ACCEPTED");
        response.set("Cache-Control", "no-store");
        response.download(name, name.slice(name.lastIndexOf("/") + 1), { root, dotfiles: "deny" }, (error?: Error) => {
          if (error && !response.headersSent) refused(api, response, new ApiError("NOT_FOUND"));
        });
      } catch (thrown) {
        refused(api, response, thrown);
      }
    };
  return { limit, get, post, download, record };
}

export function continuityRoutes(api: Api): Router {
  const router = express.Router();
  const { limit, get, record } = toolsFor(api, "continuity");
  const service = () => api.system.continuity;
  router.get("/", limit(600), get(() => service().view(), "read"));

  // The other unit, with its own token, which opens nothing else; without one configured there is no such route.
  router.post("/peer", limit(150), express.json({ limit: "1kb" }), async (request: Request, response: Response) => {
    try {
      const digest = api.system.config.continuity.peerTokenSha256;
      if (digest === "") throw new ApiError("NOT_FOUND");
      if (!api.tokenMatches(api.clientAddress(request), request.headers.authorization, digest)) throw new ApiError("UNAUTHENTICATED");
      const report = parsePeerReport(request.body);
      const news = service().changes(report);
      await service().receive(report);
      // Only what changes is written: the other unit reports every few seconds.
      if (news) {
        record({ actor: "peer-unit", role: "service" }, "continuity.peer", "continuity",
          `on_air=${report.on_air} failed=${report.failed} muted=${report.muted} local_only=${report.local_only}`);
      }
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ taken: true }).body);
    } catch (thrown) {
      refused(api, response, thrown);
    }
  });
  return router;
}

export function recorderRoutes(api: Api): Router {
  const router = express.Router();
  const { limit, get, post, download } = toolsFor(api, "recorder");
  const recorder = () => api.system.recorder;
  const span = (source: Record<string, unknown>) => [timeOf(source.from_ms, "from_ms"), timeOf(source.to_ms, "to_ms")] as const;

  router.get("/", limit(600), get(() => recorder().view(), "read"));
  router.get("/list", limit(120), get((request) => {
    const query = request.query as Record<string, unknown>;
    return recorder().list(...span(query), streamOf(query.stream));
  }, "read"));
  router.get("/marks", limit(120), get((request) => recorder().marks(...span(request.query as Record<string, unknown>)), "read"));
  router.post("/mark", limit(60), post("recorder.mark", () => "recorder", async (_request, fields) => {
    await recorder().mark(fields.text, timeOf(fields.t_ms, "t_ms"));
    return {};
  }, "acknowledge"));
  router.post("/export", limit(30), post("recorder.export", () => "recorder", async (_request, fields) => {
    if (fields.confirm !== true) throw new ApiError("INVALID_STATE", "An export needs a confirmation.", { reason: "confirmation_required" });
    await recorder().export(...span(fields), streamOf(fields.stream), fields.name);
    return { folder: `export/${String(fields.name)}` };
  }, "configure", "administer"));
  // What was on the air is content: not for every role that reads.
  router.get("/file", limit(120), download("recorder.download", (request) => recorder().file(request.query.name), "configure", "administer", "audit"));
  return router;
}

export function blackboxRoutes(api: Api): Router {
  const router = express.Router();
  const { limit, get, post, download } = toolsFor(api, "blackbox");
  const folder = () => api.system.config.blackboxDir;
  const id = (request: Request) => String(request.params.id ?? "");
  router.get("/", limit(120), get(() => {
    const found = folder() === "" ? null : captures(folder());
    return {
      enabled: folder() !== "",
      readable: folder() === "" ? null : found !== null,
      captures: found ?? [],
      /** What the supervisor says of it now; null without the supervisor backend or a fresh answer. */
      supervisor: api.system.continuity.blackbox(),
    };
  }, "read"));
  router.get("/:id", limit(60), download("blackbox.download", (request) => captureFile(folder(), id(request)), "read"));
  router.post("/:id/keep", limit(60), post("blackbox.keep", id, (request, fields) => {
    if (typeof fields.keep !== "boolean") throw new ApiError("INVALID_SCHEMA", "keep is true or false.");
    keepCapture(folder(), id(request), fields.keep);
    return { id: id(request), kept: fields.keep };
  }, "acknowledge"));
  return router;
}
