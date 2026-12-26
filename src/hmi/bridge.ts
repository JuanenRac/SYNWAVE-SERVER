// =============================================================================
// SYNWAVE - src/hmi/bridge.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// hmi-bridge: the screen of the equipment over its USB cable. It finds the port, talks, and opens it again when the
// screen goes silent or is unplugged, waiting 1 to 30 s. A program of its own, beside the server.
import { setTimeout as sleep } from "node:timers/promises";
import type { BridgeConfig } from "./config.ts";
import { findPorts, openPort, type Port } from "./port.ts";
import { LinkService } from "./service.ts";

const TURN_MS = 20;

export async function runBridge(config: BridgeConfig, stop: AbortSignal, log: (line: string) => void = console.log): Promise<void> {
  const service = new LinkService({ config, log });
  let port: Port | null = null;
  let retryMs = 1000;
  let said = "";
  let linked = false;
  const say = (line: string) => {
    if (line !== said) log(line);
    said = line;
  };
  const wait = async () => {
    await sleep(retryMs, undefined, { signal: stop }).catch(() => {});
    retryMs = Math.min(retryMs * 2, 30_000);
  };
  while (!stop.aborted) {
    if (port === null) {
      const found = config.port === "auto" ? await findPorts() : [config.port];
      if (found.length === 1) {
        try {
          port = openPort(found[0]!);
          service.reset();
          say(`port ${found[0]} opened`);
        } catch (error) {
          say(`port ${found[0]} cannot be opened: ${(error as Error).message}`);
        }
      } else say(found.length === 0 ? "no screen found" : `several screens found (${found.join(", ")}): set SYNWAVE_HMI_PORT`);
      if (port === null) {
        await wait();
        continue;
      }
    }
    try {
      service.receive(port.read());
      service.tick();
      while (!port.busy()) {
        const next = service.take();
        if (next === null) break;
        port.write(next);
      }
      if (service.linked()) retryMs = 1000;
      if (service.linked() !== linked) {
        linked = service.linked();
        log(linked ? "the screen answers" : "the screen is silent");
      }
      // a silent screen: the port is opened again, each time after a longer wait
      if (!service.silent()) {
        await sleep(TURN_MS);
        continue;
      }
    } catch (error) {
      say(`port lost: ${(error as Error).message}`);
    }
    port.close();
    port = null;
    linked = false;
    service.close();
    await wait();
  }
  port?.close();
  service.close();
}
