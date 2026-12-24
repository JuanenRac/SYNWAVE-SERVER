// =============================================================================
// SYNWAVE - tests/package.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The built program as a release package ships it: started from a folder that
// holds nothing else of the repository, on the data of version 0.0.5.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const freePort = () => new Promise<number>((done) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address() as { port: number };
    server.close(() => done(port));
  });
});

test("the built server starts with only what the package holds and takes the data of 0.0.5", { timeout: 60_000 }, async (context) => {
  const made = mkdtempSync(join(tmpdir(), "synwave-package-"));
  const app = join(made, "app");
  const data = join(made, "data");
  mkdirSync(data, { recursive: true });
  mkdirSync(app);
  copyFileSync(join(ROOT, "package.json"), join(app, "package.json"));
  copyFileSync(join(ROOT, "tests", "fixtures", "state-0.0.5.json"), join(data, "state.json"));
  // The dependencies the installer brings with npm; nothing else of the repository is next to the program.
  symlinkSync(join(ROOT, "node_modules"), join(app, "node_modules"), "junction");
  await bundle({ entryPoints: [join(ROOT, "src", "server.ts")], bundle: true, platform: "node", format: "esm", packages: "external", outfile: join(app, "dist", "server.mjs") });
  const port = await freePort();
  const child = spawn(process.execPath, ["dist/server.mjs"], { cwd: app, env: { ...process.env, SYNWAVE_DATA_DIR: data, SYNWAVE_PORT: String(port) } });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const ended = new Promise((done) => child.on("exit", done));
  context.after(async () => {
    child.kill();
    await ended;
    rmSync(join(app, "node_modules"), { force: true, recursive: false });
    rmSync(made, { recursive: true, force: true });
  });
  let health = 0;
  for (let attempt = 0; attempt < 200 && health !== 200 && child.exitCode === null; attempt += 1) {
    health = await fetch(`http://127.0.0.1:${port}/api/health`).then((answer) => answer.status, () => 0);
    if (health !== 200) await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(health, 200, output);
  assert.ok(existsSync(join(data, "synwave.db")) && existsSync(join(data, "state.json.before-database")), output);
  assert.doesNotMatch(output, /cannot be/);
});
