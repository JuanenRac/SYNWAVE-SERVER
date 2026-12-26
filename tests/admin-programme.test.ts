// =============================================================================
// SYNWAVE - tests/admin-programme.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The administrator may change the programme, and so launch the emergency warning, from the factory; a list of roles
// that an installation set, in its security file, from a client or in a backup, stays as it was.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ROLES_FILE, RoleStore } from "../src/roles.ts";
import { emptySecurity, parseSecurity } from "../src/security.ts";
import { build, removeFolder } from "./helpers.ts";

const folders: string[] = [];
after(() => folders.forEach((path) => removeFolder(path)));
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "synwave-programme-"));
  folders.push(made);
  return made;
};
const on = () => ({ enabled: true, air: false });

test("the administrator launches and ends the emergency warning from the factory", () => {
  const bench = build({ SYNWAVE_EWS: "1" });
  for (const action of ["ews.start", "ews.stop"]) {
    const answer = bench.post("/api/v1/ews", "administrator", bench.command("administrator", action, "ews", { confirm: true }));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }
});

test("a list an installation set is not changed", () => {
  const set = parseSecurity({ tokens: [], permissions: { programme: ["operator"] } });
  new RoleStore(set, "", on);
  assert.deepEqual(set.permissions.programme, ["operator"]);

  const saved = folder();
  writeFileSync(join(saved, ROLES_FILE), JSON.stringify({ version: 1, permissions: { programme: ["engineer"] } }));
  const kept = emptySecurity();
  const store = new RoleStore(kept, saved, on);
  assert.deepEqual(kept.permissions.programme, ["engineer"]);
  assert.deepEqual(store.document()?.permissions, { programme: ["engineer"] });

  const restored = emptySecurity();
  const target = new RoleStore(restored, folder(), on);
  assert.deepEqual(target.restore({ programme: ["operator", "engineer"] }), []);
  assert.deepEqual(restored.permissions.programme, ["operator", "engineer"]);

  // somebody who never changed that list gets the factory one, whatever else was changed
  const other = folder();
  writeFileSync(join(other, ROLES_FILE), JSON.stringify({ version: 1, permissions: { configure: ["engineer"] } }));
  const factory = emptySecurity();
  new RoleStore(factory, other, on);
  assert.ok(factory.permissions.programme.includes("administrator"));
});
