// =============================================================================
// SYNWAVE - tests/hmi-screen.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// End to end over a pseudo terminal: the screen's own code (tests/hmi/screen_double.cpp with core/ of SYNWAVE-HMI),
// the built program dist/hmi-bridge.mjs and a real server. Runs where SYNWAVE_HMI_SCREEN names the built screen.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Api } from "../src/api.ts";
import { createSynwaveServer } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { parseSecurity } from "../src/security.ts";
import { System } from "../src/system.ts";
import { keep, removeFolder, securityDocument, TOKENS } from "./helpers.ts";

const SCREEN = process.env.SYNWAVE_HMI_SCREEN ?? "";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("the screen's own code talks to the built bridge and server", { skip: SCREEN === "", timeout: 60_000 }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-screen-"));
  const token = randomUUID();
  const tokenFile = join(folder, "hmi.token");
  writeFileSync(tokenFile, token + "\n");
  const system = keep(new System(loadConfig({})));
  const document = securityDocument();
  document.tokens.push({ actor: "hmi-bridge", role: "operator", token_sha256: createHash("sha256").update(token).digest("hex") });
  const api = new Api(system, parseSecurity(document));
  // the time of the computer: given with or without internet
  api.displayTime.change({ internet: false });
  const server = createSynwaveServer(api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const ticks = setInterval(() => system.tick(), 100);
  system.tick();

  const screen = spawn(SCREEN, [], { stdio: ["pipe", "pipe", "inherit"] });
  let port = "";
  let shows: any = {};
  const frames: any[] = [];
  let got: any = null;
  let clock: any = null;
  createInterface({ input: screen.stdout! }).on("line", (line) => {
    const said = JSON.parse(line);
    if (said.port) port = said.port;
    if (said.shows) shows = said.shows;
    if (said.got) got = said.got;
    if (said.clock) clock = said.clock;
    if (said.frame) frames.push({ ...said.frame, payload: JSON.parse(said.frame.payload || "{}") });
  });
  const order = (line: string) => screen.stdin!.write(line + "\n");
  const until = async (look: () => unknown, what: string) => {
    for (let turns = 0; turns < 300; turns++) {
      if (look()) return;
      await sleep(50);
    }
    assert.fail(`${what}: the screen shows ${JSON.stringify(shows)}`);
  };
  let bridge: ChildProcess | null = null;
  const start = () => {
    bridge = spawn(process.execPath, [join(ROOT, "dist", "hmi-bridge.mjs")], {
      stdio: "inherit",
      env: {
        ...process.env, SYNWAVE_HMI_USB: "1", SYNWAVE_HMI_PORT: port, SYNWAVE_HMI_TOKEN_FILE: tokenFile, SYNWAVE_HMI_API: "1", SYNWAVE_HMI_LIVE: "1",
        SYNWAVE_HMI_SERVER: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      },
    });
  };
  const stop = async () => {
    const running = bridge!;
    const gone = new Promise((done) => running.once("exit", done));
    running.kill("SIGTERM");
    await gone;
    bridge = null;
  };
  const mutes = () => system.audit.filter((line: any) => line.action === "rf.inhibit" && line.actor === "hmi-bridge").length;
  try {
    await until(() => port, "a port");
    start();
    await until(() => shows.linked && shows.leds === "standby", "live state");
    order("list alarms");
    await until(() => shows.list === "ready", "the list of alarms");

    order(`send 32 100 ${JSON.stringify({ method: "GET", path: "/api/v1/me", authorization: `Bearer ${TOKENS.viewer}` })}`);
    await until(() => frames.some((frame) => frame.type === 33 && frame.id === 100), "an answer of the API");
    assert.equal(JSON.parse(frames.find((frame) => frame.type === 33 && frame.id === 100).payload.body).data.actor, "viewer-1");
    order(`send 34 101 ${JSON.stringify({ topic: "events", authorization: `Bearer ${TOKENS.viewer}` })}`);
    await until(() => frames.some((frame) => frame.type === 35 && frame.id === 101), "live data");

    // the pages of the screen's own code, with no token on the screen
    order("get /api/v1/me");
    await until(() => got, "a page of the screen");
    assert.equal(got.status, 200);
    assert.equal(JSON.parse(got.body).data.actor, "hmi-bridge");

    // the clock in the corner, read from the real answer with the screen's own parser
    order("clock");
    await until(() => clock, "the time");
    assert.equal(clock.valid, true);
    assert.ok(clock.minute >= 0, "the screen has a time to show");

    order("mute");
    await until(() => shows.mute === "completed", "a confirmed mute");
    assert.equal(mutes(), 1);

    // the bridge goes away and comes back: the screen says it knows nothing, then the state again, and nothing is repeated
    await stop();
    await until(() => !shows.linked && shows.leds === "unknown", "the loss of the link");
    start();
    await until(() => shows.linked && shows.leds === "standby", "the state after the return");
    await sleep(1000);
    assert.equal(mutes(), 1);
  } finally {
    if (bridge !== null) await stop();
    screen.kill();
    clearInterval(ticks);
    server.closeAllConnections();
    server.close();
    removeFolder(folder);
  }
});
