// =============================================================================
// SYNWAVE - src/stationRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the DAB+ streaming stations, apart from /api/v1 like the other
// routes of the machine: every role that reads may look and listen, the role
// that may configure or administer changes them, and every order is audited.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { hideStationDestinations, seesAddresses } from "./privacy.ts";
import { authorise, permissionsOf, type Identity } from "./security.ts";
import type { StationSwitch } from "./stationSwitches.ts";
import { askStations, LOGO_MAX, openStations, readAnswer } from "./stations.ts";

/** How often a session that is listening is looked at again. */
const RECHECK_MS = 5_000;
/** The channel modes a station may name; which of them a codec takes is for the station service to say. */
const CHANNEL_MODES = ["stereo", "mono", "joint_stereo", "dual_mono", "parametric_stereo"];
/** What a station may name as its encoder, psychoacoustic model and loudness leveller; "" leaves it to the service. */
const CHOICES = { encoder: ["", "synwave", "odr"], psy_model: ["", "improved", "classic", "tuned"], leveller: ["", "synwave", "loudnorm"] } as const;

/** An order that only switches ZeroMQ and live changes off or takes every further destination away. */
const turnsNetworkOff = (body: Record<string, unknown>) => {
  const entries = Object.entries(body);
  return entries.length > 0 && entries.every(([name, value]) => (name === "destinations"
    ? Array.isArray(value) && value.length === 0
    : (name === "zmq_enabled" || name === "watch_multiplex") && value === false));
};

/** An order that only stops writing ETI or EDI to files. */
const turnsFilesOff = (body: Record<string, unknown>) => {
  const entries = Object.entries(body);
  return entries.length > 0 && entries.every(([name, value]) => (name === "eti" || name === "edi") && value === false);
};

export function stationRoutes(api: Api): Router {
  const router = express.Router();
  const small = express.json({ limit: "16kb" });
  const picture = express.raw({ type: () => true, limit: LOGO_MAX });
  const config = () => api.system.config.stations;
  const switches = api.system.stationSwitches;
  // Orders are counted by address; reading and listening are not, a page asks for levels all the time.
  const orders = rateLimit({
    windowMs: 60_000, limit: api.system.config.stationOrdersPerMinute, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });

  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const reader = (request: Request): Identity => {
    const identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
    authorise(api.security, identity, "read");
    return identity;
  };
  /** The stations are changed by who may configure or administer: the engineer and the administrator by default. */
  const mayChange = (identity: Identity) => {
    const permissions = permissionsOf(api.security, identity);
    if (!permissions.configure.includes(identity.role) && !permissions.administer.includes(identity.role)) throw new ApiError("PERMISSION_DENIED");
  };
  /** The number of a station, or null. */
  const ident = (request: Request): number => {
    const text = String(request.params.id ?? "");
    if (!/^[0-9]{1,2}$/.test(text)) throw new ApiError("NOT_FOUND");
    return Number(text);
  };

  router.get("/", async (request: Request, response: Response) => {
    try {
      const identity = reader(request);
      const enabled = config().url !== "";
      const told = enabled ? await askStations(config(), "GET", "/status") : null;
      const report = seesAddresses(api.security, identity) ? told : hideStationDestinations(told);
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ enabled, report, switches: switches.view() }).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  // Only the levels and the stream under test, for a meter that asks many times each second.
  router.get("/levels", async (request: Request, response: Response) => {
    try {
      reader(request);
      switches.need("levels");
      const enabled = config().url !== "";
      const report = enabled ? await askStations(config(), "GET", "/levels") : null;
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ enabled, report }).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  router.get("/:id/logo", async (request: Request, response: Response) => {
    try {
      reader(request);
      const answer = await openStations(config(), "GET", `/stations/${ident(request)}/logo`);
      const data = await readAnswer(answer);
      const type = String(answer.headers["content-type"] ?? "");
      if (answer.statusCode !== 200 || !/^image\/(png|jpeg|gif|webp)$/.test(type)) throw new ApiError("NOT_FOUND");
      response.status(200).set({ "Cache-Control": "no-store", "Content-Type": type, "X-Content-Type-Options": "nosniff" }).end(data);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  router.get("/:id/listen", async (request: Request, response: Response) => {
    try {
      reader(request);
      const authorization = request.headers.authorization ?? "";
      switches.need("listen");
      const answer = await openStations(config(), "GET", `/listen/${ident(request)}`, undefined, 15_000);
      if (answer.statusCode !== 200) {
        answer.destroy();
        throw new ApiError(answer.statusCode === 404 ? "NOT_FOUND" : "BUSY");
      }
      const recheck = setInterval(() => {
        if (!api.stillReads(authorization)) response.destroy();
      }, RECHECK_MS);
      response.on("close", () => {
        clearInterval(recheck);
        answer.destroy();
      });
      answer.on("error", () => response.destroy());
      response.status(200).set({
        "Cache-Control": "no-store", "Content-Type": "application/octet-stream", "X-Audio-Format": "s16le; rate=48000; channels=2",
      });
      answer.pipe(response);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  /** An order: who, what it names, its body read only once allowed, and its end in the audit. */
  const order = (
    path: string, action: string | ((request: Request) => string), body: typeof small,
    run: (request: Request) => Promise<unknown>,
  ) => {
    router.post(path, orders, async (request: Request, response: Response) => {
      let identity: Identity;
      try {
        identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
      } catch (thrown) {
        refused(response, thrown);
        return;
      }
      const id = String(request.params.id ?? "");
      const audit = (outcome: string) => api.system.record({
        actor: identity.actor, role: identity.role, action: typeof action === "string" ? action : action(request),
        target: /^[0-9]{1,2}$/.test(id) ? `station-${id}` : "stations", outcome,
      });
      try {
        mayChange(identity);
        await new Promise<void>((done, fail) => body(request, response, (error?: unknown) =>
          (error ? fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA")) : done())));
        const data = await run(request);
        audit("ACCEPTED");
        response.status(200).set("Cache-Control", "no-store").json(api.reply(data).body);
      } catch (thrown) {
        audit(String((thrown as ApiError).details?.reason ?? (thrown as ApiError).code ?? "INTERNAL_FAULT"));
        refused(response, thrown);
      }
    });
  };

  const fields = (request: Request): Buffer => {
    if (!isObject(request.body)) throw new ApiError("INVALID_SCHEMA");
    if ("channel_mode" in request.body && !CHANNEL_MODES.includes(request.body.channel_mode as string)) {
      throw new ApiError("INVALID_SCHEMA", `channel_mode: ${CHANNEL_MODES.join(", ")}`, { reason: "station_not_accepted", field: "channel_mode" });
    }
    // HE-AAC is only ever on because a person said so: nothing but true or false is passed on.
    if ("sbr" in request.body && typeof request.body.sbr !== "boolean") {
      throw new ApiError("INVALID_SCHEMA", "sbr: true or false", { reason: "station_not_accepted", field: "sbr" });
    }
    for (const [field, known] of Object.entries(CHOICES)) {
      if (field in request.body && !(known as readonly unknown[]).includes(request.body[field])) {
        throw new ApiError("INVALID_SCHEMA", `${field}: ${known.map((one) => one || '""').join(", ")}`, { reason: "station_not_accepted", field });
      }
    }
    // The certificate check is only ever off because a person wrote false: nothing else is passed on.
    if ("tls_verify" in request.body && typeof request.body.tls_verify !== "boolean") {
      throw new ApiError("INVALID_SCHEMA", "tls_verify: true or false", { reason: "station_not_accepted", field: "tls_verify" });
    }
    return Buffer.from(JSON.stringify(request.body), "utf8");
  };

  /** The order runs only while its switch is on. */
  const switched = (name: StationSwitch, run: (request: Request) => Promise<unknown>) => (request: Request) => {
    switches.need(name);
    return run(request);
  };
  /** As `switched`, but an order that only turns something off is never refused. */
  const offAlways = (name: StationSwitch, off: (body: Record<string, unknown>) => boolean, run: (request: Request) => Promise<unknown>) => (request: Request) => {
    if (!(isObject(request.body) && off(request.body))) switches.need(name);
    return run(request);
  };

  order("/switches", "station.switches", small, async (request) => ({ switches: switches.write(request.body) }));
  order("/", "station.add", small, switched("edit", (request) => askStations(config(), "POST", "/stations", fields(request))));
  order("/monitor", "station.monitor", small,
    offAlways("monitor", (body) => body.station === null, (request) => askStations(config(), "POST", "/monitor", fields(request))));
  // The multiplex as a whole. These paths come before "/:id", which would take them for a station.
  const post = (path: string) => (request: Request) => askStations(config(), "POST", path, fields(request));
  const setupAction = (request: Request): string => {
    const asked = isObject(request.body) ? String(request.body.action ?? "") : "";
    return ["save", "load", "duplicate", "delete", "new"].includes(asked) ? `station.setup_${asked}` : "station.setup";
  };
  order("/ensemble", "station.ensemble", small, switched("ensemble", (request) => askStations(config(), "PUT", "/ensemble", fields(request))));
  // ZeroMQ, live changes of the multiplex and further EDI destinations; the station service checks every value.
  order("/network", "station.network", small,
    offAlways("network", turnsNetworkOff, (request) => askStations(config(), "PUT", "/network", fields(request))));
  // The general loudness leveller, part of the editing of stations; ETI and EDI written to files, part of the output.
  order("/leveller", "station.leveller", small, switched("edit", (request) => askStations(config(), "PUT", "/leveller", fields(request))));
  order("/files", "station.files", small,
    offAlways("output", turnsFilesOff, (request) => askStations(config(), "PUT", "/files", fields(request))));
  order("/output", "station.output", small, offAlways("output", (body) => body.running === false, post("/output")));
  order("/order", "station.order", small, switched("order", post("/order")));
  order("/setups", setupAction, small, switched("setups", post("/setups")));
  order("/preview", "station.preview", small, offAlways("preview", (body) => Object.keys(body).length === 0, post("/preview")));
  order("/:id", "station.change", small, switched("edit", (request) => askStations(config(), "PUT", `/stations/${ident(request)}`, fields(request))));
  order("/:id/delete", "station.remove", small, switched("edit", (request) => askStations(config(), "DELETE", `/stations/${ident(request)}`)));
  order("/:id/logo", "station.logo", picture, switched("edit", (request) => {
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) throw new ApiError("INVALID_SCHEMA");
    return askStations(config(), "PUT", `/stations/${ident(request)}/logo`, request.body);
  }));
  order("/:id/logo/delete", "station.logo_remove", small, switched("edit", (request) => askStations(config(), "DELETE", `/stations/${ident(request)}/logo`)));
  return router;
}
