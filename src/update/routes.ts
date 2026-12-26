// =============================================================================
// SYNWAVE - src/update/routes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the updates, for the roles service and administrator only. They are apart from
// /api/v1: they are about the programs of the machine, not about the radio, and
// one of them receives a file.
import express, { type Request, type Response, type Router } from "express";
import type { Api } from "../api.ts";
import { ApiError } from "../errors.ts";
import type { Identity } from "../security.ts";
import { updateError, type UpdateManager } from "./manager.ts";

async function body(request: Request, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > limit) throw updateError("too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export function updateRoutes(api: Api, updates: UpdateManager): Router {
  const router = express.Router();
  const json = express.json({ limit: "4kb" });

  const technician = (request: Request, action: string): Identity => {
    const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
    if (identity.role !== "administrator" && identity.role !== "service") {
      if (request.method === "POST") api.system.record({ actor: identity.actor, role: identity.role, action, target: "update", outcome: "PERMISSION_DENIED" });
      throw new ApiError("PERMISSION_DENIED");
    }
    return identity;
  };

  const route = (method: "get" | "post", path: string, action: string, run: (request: Request, identity: Identity) => unknown) => {
    router[method](path, async (request: Request, response: Response) => {
      let identity: Identity | null = null;
      const audit = (outcome: string) => {
        if (identity !== null && method === "post") {
          api.system.record({ actor: identity.actor, role: identity.role, action, target: "update", outcome });
        }
      };
      let answer;
      try {
        identity = technician(request, action);
        if (action !== "update.upload" && method === "post") await new Promise<void>((done, fail) => json(request, response, (error) => (error ? fail(new ApiError("INVALID_SCHEMA")) : done())));
        const result = await run(request, identity);
        answer = api.reply(result);
        audit((result as { confirmation?: unknown }).confirmation === undefined ? "ACCEPTED" : "CONFIRMATION_ASKED");
      } catch (thrown) {
        answer = api.refusal(thrown);
        audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
      }
      // What is left of a refused upload is read away, so that the answer reaches a client that is still sending.
      request.resume();
      response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
    });
  };

  const fields = (request: Request) => (typeof request.body === "object" && request.body !== null ? (request.body as Record<string, unknown>) : {});
  const confirmed = (request: Request) => {
    if (fields(request).confirm !== true) throw updateError("confirmation_missing");
    return fields(request);
  };

  route("get", "/", "update.view", () => updates.view());
  // The operating system of the machine: an administrator only, also to look.
  const administrator = (identity: Identity) => {
    if (identity.role !== "administrator") throw new ApiError("PERMISSION_DENIED");
  };
  route("get", "/system", "update.system_view", (_request, identity) => {
    administrator(identity);
    return updates.systemView();
  });
  route("post", "/system/check", "update.system_check", (_request, identity) => {
    administrator(identity);
    return updates.systemCheck();
  });
  route("post", "/system/apply", "update.system_upgrade", (request, identity) => {
    administrator(identity);
    const input = confirmed(request);
    return updates.systemApply(input.digest, order(input, identity));
  });
  route("post", "/upload", "update.upload", async (request) => {
    updates.gateUpload();
    if (!request.is("application/octet-stream")) throw updateError("bad_request");
    const archive = await body(request, updates.config.maxBytes);
    return updates.upload(String(request.headers["x-synwave-file"] ?? ""), archive, String(request.headers["x-synwave-signature"] ?? ""));
  });
  route("post", "/github", "update.github", (request) => updates.check(fields(request).component));
  const order = (input: Record<string, unknown>, identity: Identity) =>
    ({ actor: identity.actor, ...(input.confirmation === undefined ? {} : { confirmation: input.confirmation }) });
  route("post", "/install", "update.install", (request, identity) => {
    const input = confirmed(request);
    return updates.install(input.plan_id, input.downgrade === true, order(input, identity), input.at);
  });
  route("post", "/cancel", "update.cancel", () => updates.cancel());
  route("post", "/rollback", "update.rollback", (request, identity) => {
    const input = confirmed(request);
    return updates.rollback(input.component, order(input, identity));
  });
  return router;
}
