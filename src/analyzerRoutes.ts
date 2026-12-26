// =============================================================================
// SYNWAVE - src/analyzerRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The orders for the RF analyzer, apart from /api/v1 like the routes of the
// stations: where its receiver listens, the parts of its report, a SIMULATED
// fault of its synthetic signal and the limits that raise alarms. Reception only.
// They need the role that configures or administers, and every order is audited;
// every role that reads may look at the limits.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { AnalyzerDocument } from "./analyzer.ts";
import type { Api } from "./api.ts";
import { calibrationOrder } from "./calibrationOrder.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { authorise, permissionsOf, type Identity } from "./security.ts";

const KEYS = ["frequency_hz", "sample_rate_hz", "gain_db"];
const ORDERS_PER_MINUTE = 60;
/** Studio asks for the limits every two seconds while their card is open; several may sit behind one address. */
export const READS_PER_MINUTE = 600;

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

  /** An order: authenticated, allowed, read, carried out and audited, in that order. */
  const order = (path: string, action: string, body: typeof small, carry: (sent: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>) =>
    router.post(path, orders, async (request: Request, response: Response) => {
      let identity: Identity;
      try {
        identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
      } catch (thrown) {
        refused(response, thrown);
        return;
      }
      const audit = (outcome: string) =>
        api.system.record({ actor: identity.actor, role: identity.role, action, target: "analyzer", outcome });
      try {
        const permissions = permissionsOf(api.security, identity);
        // The maintenance account also gives these orders: they only move what is received and judged. Not from the screen.
        const maintenance = identity.role === "service" && identity.screen !== true && identity.panel !== true;
        if (!maintenance && !permissions.configure.includes(identity.role) && !permissions.administer.includes(identity.role)) {
          throw new ApiError("PERMISSION_DENIED");
        }
        // The body is read only once the order is allowed.
        await new Promise<void>((done, fail) => body(request, response, (error?: unknown) =>
          (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
        const answer = await carry(request.body);
        audit("ACCEPTED");
        response.status(200).set("Cache-Control", "no-store").json(api.reply(answer).body);
      } catch (thrown) {
        audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
        refused(response, thrown);
      }
    });

  const limits = () => ({ enabled: api.system.analyzer.enabled, checks: api.system.analyzer.alarms.view(), features: api.system.analyzer.alarms.features });

  // Reads are counted apart, so that looking at the limits never uses up the orders.
  const reads = rateLimit({
    windowMs: 60_000, limit: READS_PER_MINUTE, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });

  router.get("/alarms", reads, (request: Request, response: Response) => {
    try {
      authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");
      response.status(200).set("Cache-Control", "no-store").json(api.reply(limits()).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });
  router.get("/calibration", reads, async (request: Request, response: Response) => {
    try {
      authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ calibration_profiles: await api.system.analyzer.calibration() }).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });
  order("/calibration", "analyzer.calibration", small, async (sent) => ({ calibration_profiles: await api.system.analyzer.calibrate(calibrationOrder(sent)) }));
  order("/tuning", "analyzer.tune", small, async (sent) => ({ tuning: await api.system.analyzer.tune(changesOf(sent)) }));
  order("/alarms", "analyzer.alarms", express.json({ limit: "4kb" }), (sent) => {
    if (!isObject(sent) || Object.keys(sent).some((key) => key !== "checks")) throw new ApiError("INVALID_SCHEMA", "checks, and nothing else.");
    api.system.analyzer.alarms.write(sent);
    return limits();
  });
  order("/options", "analyzer.options", small, async (sent) => {
    if (!isObject(sent) || Object.keys(sent).length === 0 || Object.keys(sent).some((key) => !["features", "simulation_fault"].includes(key))) {
      throw new ApiError("INVALID_SCHEMA", "features and simulation_fault, and nothing else.");
    }
    // The parts chosen are kept here; a simulated fault is not: a restart of the analyzer ends it.
    if (sent.features !== undefined) api.system.analyzer.alarms.write({ features: sent.features });
    return { options: await api.system.analyzer.options(sent) };
  });
  // The campaigns and the FM history, which the analyzer keeps: read by every role that reads, ordered like the rest.
  const passed = (path: AnalyzerDocument) =>
    router.get(`/${path}`, reads, async (request: Request, response: Response) => {
      try {
        authorise(api.security, api.authenticate(api.clientAddress(request), request.headers.authorization), "read");
        const asked = new URLSearchParams();
        for (const name of ["id", "a", "b", "format", "lang"]) {
          const value = request.query[name];
          if (typeof value === "string" && value.length <= 128) asked.set(name, value);
        }
        const found = await api.system.analyzer.passThrough(path, asked.size === 0 ? "" : `?${asked}`);
        response.set("Cache-Control", "no-store");
        // A document is answered like every other one; a report to keep (CSV, PDF) as the analyzer wrote it.
        if (found.type.startsWith("application/json")) response.status(200).json(api.reply(JSON.parse(found.data.toString("utf8")) as Record<string, unknown>).body);
        else response.status(200).set("Content-Type", found.type).set("X-Content-Type-Options", "nosniff").send(found.data);
      } catch (thrown) {
        refused(response, thrown);
      }
    });
  for (const path of ["fm/history", "campaigns", "campaigns/run", "campaigns/compare"] as const) passed(path);
  for (const path of ["fm/history", "campaigns"] as const) {
    order(`/${path}`, `analyzer.${path === "campaigns" ? "campaigns" : "fm_history"}`, express.json({ limit: "16kb" }), async (sent) => {
      if (!isObject(sent)) throw new ApiError("INVALID_SCHEMA");
      const found = await api.system.analyzer.passThrough(path, "", sent);
      return JSON.parse(found.data.toString("utf8")) as Record<string, unknown>;
    });
  }
  return router;
}
