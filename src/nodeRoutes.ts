// =============================================================================
// SYNWAVE - src/nodeRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the nodes, apart from /api/v1 like the other routes of the
// machine: every role that reads may look, only an administrator enrols or
// removes, each time with a confirmation, and every order is audited.
import express, { type Request, type Response, type Router } from "express";
import { refuse } from "./accounts.ts";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { authorise, type Identity } from "./security.ts";

export function nodeRoutes(api: Api): Router {
  const router = express.Router();
  const small = express.json({ limit: "4kb" });
  const nodes = api.system.nodes;

  const send = async (response: Response, run: () => unknown) => {
    let answer;
    try {
      answer = api.reply(await run());
    } catch (thrown) {
      answer = api.refusal(thrown);
    }
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };

  router.get("/", (request: Request, response: Response) => void send(response, () => {
    authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");
    return nodes.view();
  }));

  const order = (path: string, action: string, run: (nodeId: string, fields: Record<string, unknown>, identity: Identity) => void) => {
    router.post(path, (request: Request, response: Response) => void send(response, async () => {
      const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
      const nodeId = String(request.params.name ?? "");
      // Only the shape of a name goes to the audit.
      const target = /^[a-z0-9][a-z0-9-]{0,31}$/.test(nodeId) ? nodeId : "?";
      const audit = (outcome: string) => api.system.record({ actor: identity.actor, role: identity.role, action, target, outcome });
      try {
        if (identity.role !== "administrator") throw new ApiError("PERMISSION_DENIED");
        await new Promise<void>((done, fail) => small(request, response, (error?: unknown) => (error ? fail(new ApiError("INVALID_SCHEMA")) : done())));
        const fields = isObject(request.body) ? request.body : {};
        if (fields.confirm !== true) throw refuse("INVALID_SCHEMA", "confirmation_missing");
        run(nodeId, fields, identity);
        audit("ACCEPTED");
        return nodes.view();
      } catch (thrown) {
        audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
        throw thrown;
      }
    }));
  };

  order("/:name/enrol", "node.enrol", (nodeId, fields, identity) => nodes.enrol(nodeId, fields.fingerprint, identity.actor));
  order("/:name/delete", "node.remove", (nodeId, _fields, identity) => nodes.remove(nodeId, identity.actor));
  return router;
}
