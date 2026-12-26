// =============================================================================
// SYNWAVE - src/app.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import { createServer, type Server } from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { WebSocket, WebSocketServer } from "ws";
import { adminRoutes } from "./admin.ts";
import { analyzerRoutes } from "./analyzerRoutes.ts";
import { broadcastRoutes } from "./broadcastRoutes.ts";
import { Api } from "./api.ts";
import { loadConfig } from "./config.ts";
import { LogBook } from "./logbook.ts";
import { metricsText } from "./metrics.ts";
import { levelsRoutes } from "./levelsRoutes.ts";
import { maintenanceRoutes, type Maintenance } from "./maintenance.ts";
import { blackboxRoutes, continuityRoutes, recorderRoutes } from "./equipmentRoutes.ts";
import { ApiError } from "./errors.ts";
import { processorRoutes, processorWatch } from "./processorRoutes.ts";
import { audioRoutes } from "./audioRoutes.ts";
import { muxControlRoutes } from "./muxControlRoutes.ts";
import { muxStatusRoutes } from "./muxStatusRoutes.ts";
import { nodeRoutes } from "./nodeRoutes.ts";
import { pairingRoutes } from "./pairingRoutes.ts";
import { receptionRoutes } from "./receptionRoutes.ts";
import type { ServerSettings } from "./serverSettings.ts";
import { serverSettingsRoutes } from "./serverSettingsRoutes.ts";
import { gridRoutes } from "./gridRoutes.ts";
import { powerRoutes } from "./powerRoutes.ts";
import { rdsSourceRoutes } from "./rdsSourceRoutes.ts";
import { stationRoutes } from "./stationRoutes.ts";
import { isObject } from "./schema.ts";
import { hideDestinations, seesAddresses } from "./privacy.ts";
import { authorise, emptySecurity, type Identity } from "./security.ts";
import { status, VERSION } from "./status.ts";
import { System } from "./system.ts";
import { UpdateManager, type UpdateHooks } from "./update/manager.ts";
import { updateRoutes } from "./update/routes.ts";

export { status, VERSION };

/** A WebSocket client that does not read is cut off before it holds too much memory. */
const BUFFER_MAX = 1_000_000;
const AUTH_TIMEOUT_MS = 10_000;

/** Sent with every answer: nothing of this server is a page, is to be kept by a cache or is to be read as another type. */
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cache-control": "no-store",
};

/** How the updates see the transmitter, and where their notices go. */
export function updateHooks(system: System): UpdateHooks {
  return {
    quiet: () => system.subsystem.muteConfirmed() === true && system.subsystem.disarmed() === true && system.transmitter !== "TX_ACTIVE",
    notice: (type, payload) => system.emit(type, type === "UPDATE_SCHEDULED_DROPPED" ? "WARNING" : "INFO", payload),
  };
}

/** Without an API of its own there are no users: only health, information and the status channel answer. */
export function createSynwaveServer(
  api = new Api(new System(loadConfig({})), emptySecurity()), updates = new UpdateManager(api.system.config.update, undefined, undefined, updateHooks(api.system)),
  maintenance: Maintenance = { log: new LogBook() },
  settings?: ServerSettings,
): Server {
  const app = express();
  app.disable("x-powered-by");
  if (api.system.config.securityHeaders) {
    app.use((_request, response, next) => {
      response.set(SECURITY_HEADERS);
      next();
    });
  }
  app.get("/api/health", (_request, response) => {
    response.json(status());
  });
  app.get("/api/info", (_request, response) => {
    response.json({ ecosystem: "SYNWAVE", name: "SYNWAVE-SERVER", version: VERSION });
  });
  // Its own token, which opens nothing else; without one configured there is no such route.
  if (api.system.config.metricsTokenSha256 !== "") {
    app.get("/metrics", (request, response) => {
      try {
        if (!api.metricsAllowed(api.clientAddress(request), request.headers.authorization)) throw new ApiError("UNAUTHENTICATED");
      } catch (thrown) {
        const answer = api.refusal(thrown);
        response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
        return;
      }
      response.set("Cache-Control", "no-store").type("text/plain; version=0.0.4").send(metricsText(api.system, api.backups));
    });
  }
  // Before the JSON reader: these routes read their own bodies.
  app.use("/api/admin/update", updateRoutes(api, updates));
  app.use("/api/admin/system", maintenanceRoutes(api, maintenance));
  if (settings !== undefined) {
    api.system.serverSettings = settings;
    app.use("/api/admin/settings", serverSettingsRoutes(api, settings));
  }
  app.use("/api/nodes", nodeRoutes(api));
  app.use("/api/stations", stationRoutes(api));
  app.use("/api/analyzer", analyzerRoutes(api));
  app.use("/api/rds/sources", rdsSourceRoutes(api));
  app.use("/api/power", powerRoutes(api));
  app.use("/api/grid", gridRoutes(api));
  app.use("/api/pairing", pairingRoutes(api));
  app.use("/api/reception", receptionRoutes(api));
  app.use("/api/levels", levelsRoutes(api));
  app.use("/api/mux-status", muxStatusRoutes(api));
  app.use("/api/multiplex/control", muxControlRoutes(api));
  app.use("/api/broadcast", broadcastRoutes(api));
  app.use("/api/processor", processorRoutes(api));
  app.use("/api/audio", audioRoutes(api));
  app.use("/api/continuity", continuityRoutes(api));
  app.use("/api/recorder", recorderRoutes(api));
  app.use("/api/blackbox", blackboxRoutes(api));
  app.use("/api", adminRoutes(api));
  // A whole timetable is larger than any other command; the reader below then finds the body already read.
  app.use("/api/v1/programme/timetable", express.json({ limit: "256kb" }));
  // So is a whole multiplex configuration.
  app.use("/api/v1/dab/multiplex", express.json({ limit: "160kb" }));
  // And the RDS settings with their saved presets.
  app.use("/api/v1/rds/settings", express.json({ limit: "192kb" }));
  app.use(express.json({ limit: "16kb" }));
  app.use((request: Request, response: Response) => {
    const answer = api.handle({
      method: request.method,
      url: request.originalUrl,
      authorization: request.headers.authorization,
      body: request.body as unknown,
      address: api.clientAddress(request),
    });
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  });
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const tooLarge = isObject(error) && error.status === 413;
    const answer = api.failure(tooLarge ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA");
    response.status(answer.status).json(answer.body);
  });
  const server = createServer(app);
  const sockets = attachSockets(server, api);
  server.on("close", () => sockets.close());
  return server;
}

/** The status is public. The rest needs a token, sent as the first message; no order arrives this way. */
function attachSockets(server: Server, api: Api): WebSocketServer {
  const sockets = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: 1024,
    // A browser always says where it comes from; a page that is not listed may not connect.
    verifyClient: ({ origin }: { origin: string | undefined }) => {
      const { allowedOrigins, wsMaxClients } = api.system.config;
      if (wsMaxClients > 0 && sockets.clients.size >= wsMaxClients) return false;
      return !origin || allowedOrigins.includes(origin);
    },
  });
  sockets.on("connection", (socket, request) => {
    const address = api.clientAddress(request);
    const send = (message: unknown) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > BUFFER_MAX) socket.terminate();
      else socket.send(JSON.stringify(message));
    };
    let release: (() => void) | null = null;
    let authorization = "";
    let meters: ReturnType<typeof processorWatch> | null = null;
    const timeout = setTimeout(() => socket.close(1008, "authentication expected"), AUTH_TIMEOUT_MS);
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(timeout);
      release?.();
    });
    socket.on("message", (data) => {
      // Frames that arrive while a refused socket is closing are not looked at.
      if (socket.readyState !== WebSocket.OPEN) return;
      if (release !== null) {
        // Once signed in, only which meters of the audio processor are watched is read.
        try {
          const message = JSON.parse(data.toString()) as unknown;
          if (isObject(message) && message.type === "meters") meters?.watch(message.unit);
        } catch {
          // anything else is ignored
        }
        return;
      }
      let identity: Identity;
      try {
        const message = JSON.parse(data.toString()) as unknown;
        const token = isObject(message) && message.type === "auth" && typeof message.token === "string" ? message.token : "";
        authorization = `Bearer ${token}`;
        identity = api.authenticate(address, authorization);
        authorise(api.security, identity, "read");
      } catch {
        socket.close(1008, "authentication failed");
        return;
      }
      clearTimeout(timeout);
      const shown = seesAddresses(api.security, identity);
      // A session that was closed, expired or revoked stops receiving.
      const ended = () => {
        if (api.stillReads(authorization)) return false;
        socket.close(1008, "session ended");
        return true;
      };
      const events = api.system.subscribe((event) => {
        if (api.system.config.eventsRecheck && ended()) return;
        send({ type: "event", event });
      });
      const ticks = api.system.onTick(() => {
        const dab = api.system.simulator.dab();
        if (!ended()) send({ type: "telemetry", readings: api.system.simulator.telemetry(), fm: api.system.simulator.fm(), dab: shown ? dab : hideDestinations(dab) });
      });
      meters = processorWatch(api, send, () => !ended());
      release = () => {
        meters?.stop();
        events();
        ticks();
      };
      send({ type: "snapshot", data: api.snapshot() });
    });
    send(status());
  });
  return sockets;
}
