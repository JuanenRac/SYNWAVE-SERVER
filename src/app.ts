// =============================================================================
// SYNWAVE - src/app.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D)
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import { createServer, type Server } from "node:http";
import express from "express";
import { WebSocketServer } from "ws";

export const VERSION = "0.0.1";

/** What the server says about itself. There is no transmit path in this skeleton, so it is always inhibited. */
export function status() {
  return { service: "SYNWAVE-SERVER", version: VERSION, status: "ok", transmit: "inhibited" };
}

export function createSynwaveServer(): Server {
  const app = express();
  app.disable("x-powered-by");
  app.get("/api/health", (_request, response) => {
    response.json(status());
  });
  app.get("/api/info", (_request, response) => {
    response.json({ ecosystem: "SYNWAVE", name: "SYNWAVE-SERVER", version: VERSION });
  });
  const server = createServer(app);
  const sockets = new WebSocketServer({ server, path: "/ws", maxPayload: 1024 });
  sockets.on("connection", (socket) => {
    socket.send(JSON.stringify(status()));
  });
  server.on("close", () => sockets.close());
  return server;
}
