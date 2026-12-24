// =============================================================================
// SYNWAVE - tests/dab-multiplex-chain.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The server against the real DAB chain service and multiplexer of SYNWAVE-MUX:
// apply, refusal and the way back. Runs when SYNWAVE_MUX_DIR (the checkout) and
// SYNWAVE_MUXD (the built program) are set; the workflow "DAB multiplex" does.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Api } from "../src/api.ts";
import { loadConfig } from "../src/config.ts";
import { parseSecurity } from "../src/security.ts";
import { System } from "../src/system.ts";
import { data, securityDocument, TOKENS } from "./helpers.ts";

const mux = process.env.SYNWAVE_MUX_DIR ?? "";
const muxd = process.env.SYNWAVE_MUXD ?? "";

test("apply, refuse and go back with the real chain service", { skip: mux === "" || muxd === "", timeout: 90_000 }, async (context) => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-apply-chain-"));
  const original = readFileSync(join(mux, "docs", "examples", "multiplex.conf"), "utf8");
  writeFileSync(join(folder, "multiplex.conf"), original);
  writeFileSync(join(folder, "chain.conf"), [
    "multiplex_file = multiplex.conf", `mux_program = ${muxd}`, "data_dir = out", "statistics_interval_ms = 200",
    "apply_file = request.json", "",
  ].join("\n"));
  const service = spawn("python3", [join(mux, "tools", "synwave_chain.py"), "--config", join(folder, "chain.conf")], { stdio: "inherit" });
  const clock = { mono: () => performance.now(), wall: () => new Date() };
  const system = new System(loadConfig({
    SYNWAVE_DAB_CHAIN_FILE: join(folder, "out", "statistics.json"), SYNWAVE_DAB_APPLY_FILE: join(folder, "request.json"),
  }), clock);
  const api = new Api(system, parseSecurity(securityDocument()));
  context.after(async () => {
    service.kill("SIGTERM");
    await new Promise((done) => service.once("exit", done));
    rmSync(folder, { recursive: true, force: true });
  });

  const call = (method: "GET" | "POST", url: string, body?: unknown) =>
    api.handle({ method, url, authorization: `Bearer ${TOKENS.engineer}`, address: "local", body });
  const view = () => data(call("GET", "/api/v1/dab/multiplex"));
  const until = async (states: string[]) => {
    for (let tries = 0; tries < 300; tries += 1) {
      system.tick();
      if (states.includes(view().state)) return view();
      await sleep(100);
    }
    return assert.fail(`the chain did not say ${states.join(" or ")}: ${JSON.stringify(view())}`);
  };
  const send = (action: "apply" | "revert", multiplex?: string) => {
    const answer = call("POST", `/api/v1/dab/multiplex${action === "revert" ? "/revert" : ""}`, {
      command_id: randomUUID(), actor: "engineer-1", target: "multiplex", action: `multiplex.${action}`,
      timestamp_utc: new Date().toISOString(), parameters: { confirm: true, ...(multiplex === undefined ? {} : { multiplex }) },
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  };
  const label = () => (data(call("GET", "/api/v1/telemetry/dab")).chain as { ensemble: { label: string } | null }).ensemble?.label;

  const start = await until(["idle"]);
  send("apply", original.replace("bitrate_kbps = 64", "bitrate_kbps = 7"));
  const refused = await until(["rejected", "applied", "rolled_back"]);
  assert.deepEqual([refused.state, refused.revision, label()], ["rejected", start.revision, "SYNWAVE Lab"], refused.detail ?? "");

  send("apply", original.replace("label = SYNWAVE Lab", "label = SYNWAVE Two"));
  const applied = await until(["rejected", "applied", "rolled_back"]);
  assert.deepEqual([applied.state, applied.can_revert, label()], ["applied", true, "SYNWAVE Two"], applied.detail ?? "");
  assert.notEqual(applied.revision, start.revision);

  send("revert");
  const back = await until(["rejected", "applied", "rolled_back"]);
  assert.deepEqual([back.state, back.revision, label()], ["applied", start.revision, "SYNWAVE Lab"], back.detail ?? "");

  // Network settings alone: the multiplex in use stays, and the chain says what it uses.
  assert.equal(view().takes_network, true);
  const network = {
    zmq_enabled: false, watch_multiplex: true, inputs: [],
    destinations: [{ id: 1, kind: "udp", address: "127.0.0.1", port: 9, pft: false, fec: null, enabled: false }],
  };
  const answer = call("POST", "/api/v1/dab/multiplex", {
    command_id: randomUUID(), actor: "engineer-1", target: "multiplex", action: "multiplex.apply",
    timestamp_utc: new Date().toISOString(), parameters: { confirm: true, network },
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const taken = await until(["rejected", "applied", "rolled_back"]);
  assert.deepEqual([taken.state, taken.revision], ["applied", start.revision], taken.detail ?? "");
  const used = () => (data(call("GET", "/api/v1/telemetry/dab")).chain as { network: unknown }).network;
  for (let tries = 0; tries < 50 && used() === null; tries += 1) await sleep(100);
  assert.deepEqual(used(), network);
  system.tick();
  const results = system.audit.filter((entry) => entry.action === "multiplex.result").map((entry) => entry.outcome);
  assert.deepEqual(results, ["REJECTED", "APPLIED", "APPLIED", "APPLIED"]);
  assert.equal(readFileSync(join(folder, "multiplex.conf"), "utf8"), original);
});
