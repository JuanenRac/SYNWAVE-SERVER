// =============================================================================
// SYNWAVE - tests/upgrade.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// An installation that exists is updated: the data folder that version 0.1.3
// left (tests/fixtures/upgrade-0.1.3, written by that version) starts with this
// code, with nothing set aside, nothing lost and every new function off.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Api } from "../src/api.ts";
import { parseSecurity } from "../src/security.ts";
import { ServerSettings, SETTINGS_FILE } from "../src/serverSettings.ts";
import { System } from "../src/system.ts";
import { keep, removeFolder, securityDocument, TOKENS } from "./helpers.ts";

const folders: string[] = [];
after(() => folders.forEach(removeFolder));

function installation() {
  const folder = mkdtempSync(join(tmpdir(), "synwave-upgrade-"));
  folders.push(folder);
  cpSync(new URL("./fixtures/upgrade-0.1.3", import.meta.url), folder, { recursive: true });
  return folder;
}

function start(folder: string) {
  const warnings: string[] = [];
  const settings = ServerSettings.load({ SYNWAVE_DATA_DIR: folder }, (message) => warnings.push(message));
  const system = keep(new System(settings.config));
  const api = new Api(system, parseSecurity(securityDocument()));
  const get = (url: string) => api.handle({ method: "GET", url, authorization: `Bearer ${TOKENS.administrator}`, address: "local" }).body.data as any;
  return { settings, system, api, warnings, get };
}

test("the data folder of the release before starts as it was left", () => {
  const folder = installation();
  const bench = start(folder);
  assert.deepEqual(bench.warnings, []);
  assert.deepEqual(readdirSync(folder).filter((name) => name.includes(".bad-")), []);
  const config = bench.settings.config;
  assert.deepEqual([config.sessionTtlMs, config.panelPin, config.notices.name, config.update.upload, config.backup.keep],
    [3_600_000, true, "Old station", true, 3]);
  assert.equal(bench.system.stationSwitches.view().listen, false);
  assert.equal(bench.system.preferences.view("viewer-1").preferences.language, "es");
  assert.match(readFileSync(join(folder, "users.json"), "utf8"), /"maria"/);
  const audit = bench.get("/api/v1/audit/verify");
  assert.equal(audit.intact, true);
  assert.ok(audit.entries > 0);
});

test("what the update brought is off until somebody switches it on", () => {
  const { settings, system } = start(installation());
  const config = settings.config;
  assert.deepEqual(
    [config.ews.enabled, config.ews.audio, config.ews.resume, config.ews.area, config.update.system, config.muxControl.enabled, config.broadcastInputsFile, config.broadcastStatusFile],
    [false, false, false, "", false, false, "", ""],
  );
  assert.equal(system.ews.view(true).active, false);
});

test("a saved setting this version does not know stays in the file for the version that does", () => {
  const folder = installation();
  const path = join(folder, SETTINGS_FILE);
  const written = JSON.parse(readFileSync(path, "utf8")) as { values: Record<string, unknown> };
  written.values["later.option"] = 7;
  written.values["session.per_account"] = "many";
  writeFileSync(path, JSON.stringify(written));
  const bench = start(folder);
  assert.equal(bench.warnings.length, 2);
  bench.settings.change({ "system.backup_keep": 9 });
  const kept = () => (JSON.parse(readFileSync(path, "utf8")) as { values: Record<string, unknown> }).values;
  assert.equal(kept()["later.option"], 7);
  assert.equal(kept()["session.per_account"], "many");
  assert.equal(kept()["system.backup_keep"], 9);
  // A new value for one of them takes its place.
  bench.settings.change({ "session.per_account": 4 });
  assert.equal(kept()["session.per_account"], 4);
});
