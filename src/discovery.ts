// =============================================================================
// SYNWAVE - src/discovery.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Answering the apps that look for the server on the local network (UDP, a
// protocol of SYNWAVE, docs/API.md). Off unless switched on; only addresses of
// the local network are answered; nothing secret is in an answer.
import { createSocket, type Socket } from "node:dgram";

export const DISCOVERY_SERVICE = "synwave";
const QUESTION_MAX_BYTES = 256;
/** Answers in one second, all askers together. */
export const DISCOVERY_ANSWERS_PER_SECOND = 20;
const NONCE = /^[0-9a-f]{16,32}$/;

export interface DiscoveryFacts {
  name: string;
  /** The HTTPS port; the address is the one the answer comes from. */
  port: number;
  version: string;
  /** SHA-256 of the certificate of that port; "" when it is not known. */
  cert: string;
}

/** Private, link-local and loopback addresses: nobody else is answered. */
export const localAddress = (address: string): boolean =>
  /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address) || address === "::1" || /^(fe80|f[cd][0-9a-f]{2}):/i.test(address);

/** The nonce of a question, or null when the datagram is not one. */
export function parseQuestion(data: Buffer): string | null {
  if (data.length > QUESTION_MAX_BYTES) return null;
  try {
    const found = JSON.parse(data.toString("utf8")) as { service?: unknown; v?: unknown; discover?: unknown } | null;
    if (found?.service !== DISCOVERY_SERVICE || found.v !== 1 || typeof found.discover !== "string") return null;
    return NONCE.test(found.discover) ? found.discover : null;
  } catch {
    return null;
  }
}

export class DiscoveryResponder {
  private socket: Socket | null = null;
  private windowStart = 0;
  private answered = 0;
  private readonly port: number;
  private readonly facts: () => DiscoveryFacts;
  private readonly now: () => number;

  constructor(port: number, facts: () => DiscoveryFacts, now: () => number = Date.now) {
    this.port = port;
    this.facts = facts;
    this.now = now;
  }

  get listening(): boolean {
    return this.socket !== null;
  }

  /** The port in use; 0 while stopped. */
  get boundPort(): number {
    try {
      return this.socket?.address().port ?? 0;
    } catch {
      return 0;
    }
  }

  set(on: boolean): void {
    if (on === this.listening) return;
    if (!on) {
      this.socket?.close();
      this.socket = null;
      return;
    }
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    this.socket = socket;
    socket.on("error", (error) => {
      console.error("discovery:", error.message);
      socket.close();
      if (this.socket === socket) this.socket = null;
    });
    socket.on("message", (data, sender) => {
      const nonce = localAddress(sender.address) ? parseQuestion(data) : null;
      if (nonce === null || !this.allowed()) return;
      socket.send(JSON.stringify({ service: DISCOVERY_SERVICE, v: 1, reply: nonce, ...this.facts() }), sender.port, sender.address, () => {});
    });
    socket.bind(this.port);
  }

  private allowed(): boolean {
    const now = this.now();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.answered = 0;
    }
    this.answered += 1;
    return this.answered <= DISCOVERY_ANSWERS_PER_SECOND;
  }
}
