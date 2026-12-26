// =============================================================================
// SYNWAVE - tests/analyzer-campaigns.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Campaigns and FM history handed on to the analyzer, with a stand-in that answers like it.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { build, TOKENS } from "./helpers.ts";

test("reports keep their content type, orders are passed on and need the permission", async (context) => {
  const seen: string[] = [];
  const analyzer = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    const csv = request.url?.includes("format=csv");
    response.writeHead(200, { "content-type": csv ? "text/csv; charset=utf-8" : "application/json" });
    response.end(csv ? "a;b\n" : JSON.stringify({ campaigns: { enabled: false } }));
  });
  await new Promise<void>((done) => analyzer.listen(0, "127.0.0.1", done));
  const bench = build({ SYNWAVE_ANALYZER_URL: `http://127.0.0.1:${(analyzer.address() as AddressInfo).port}` });
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  context.after(() => {
    server.closeAllConnections();
    server.close();
    analyzer.closeAllConnections();
    analyzer.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/analyzer`;
  const headers = (role: keyof typeof TOKENS) => ({ authorization: `Bearer ${TOKENS[role]}`, "content-type": "application/json" });
  const report = await fetch(`${base}/campaigns/run?id=x&format=csv&other=1`, { headers: headers("operator") });
  assert.equal(report.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(await report.text(), "a;b\n");
  assert.ok(seen.includes("GET /api/v1/analyzer/campaigns/run?id=x&format=csv"));
  const order = { method: "POST", body: JSON.stringify({ action: "enable", enabled: true }) };
  assert.equal((await fetch(`${base}/campaigns`, { ...order, headers: headers("operator") })).status, 403);
  assert.equal((await fetch(`${base}/campaigns`, { ...order, headers: headers("administrator") })).status, 200);
  assert.ok(seen.includes("POST /api/v1/analyzer/campaigns"));
});
