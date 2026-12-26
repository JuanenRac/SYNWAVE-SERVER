// =============================================================================
// SYNWAVE - tests/rds-sources.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The data sources of RDS against stand-ins of this computer: a web server with
// JSON, an audio stream with titles, a TCP line server, a broker and a watched file.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { isInternal } from "../src/rdsReaders.ts";
import { compose, NEW_SOURCE, parseSource, type Source } from "../src/rdsSources.ts";
import { build, data, removeFolder, TOKENS } from "./helpers.ts";

const source = (changes: Partial<Source>): Source => ({ ...NEW_SOURCE, id: "one", enabled: true, insecure: true, ...changes });
const listen = (server: Server) => new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));
const HERE = { SYNWAVE_RDS_SOURCE_HOSTS: "127.0.0.1" };
type Bench = ReturnType<typeof build>;
const put = (bench: Bench, ...list: unknown[]) => {
  bench.system.rds.settings = { ...bench.system.rds.settings, switches: { ...bench.system.rds.settings.switches, sources: true } };
  bench.system.rdsSources.replace(bench.system.rdsSources.revision, list);
};
const shown = (bench: Bench) => data(bench.get("/api/v1/rds")).effective;
const WHEN = { station: "WAVE", timeZone: "UTC", instant: 0, language: "en", synced: true, frequency: null } as const;
const test1 = async (bench: Bench, value: Source) => bench.system.testRdsSource(value);

test("internal addresses are told from public ones", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.0.9", "169.254.1.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
    assert.ok(isInternal(address), address);
  }
  for (const address of ["93.184.216.34", "2606:4700::1111"]) assert.ok(!isInternal(address), address);
});

test("a source is checked: TLS unless said otherwise, no credentials in the address, one topic, a plain file name", () => {
  const bad = (changes: Partial<Source>) => "problems" in parseSource(source(changes));
  assert.ok(bad({ url: "http://example.com/a", insecure: false }));
  assert.ok(bad({ url: "ftp://example.com/a" }));
  assert.ok(bad({ url: "https://user:word@example.com/a" }));
  assert.ok(bad({ type: "mqtt", url: "mqtts://example.com", topic: "radio/#" }));
  assert.ok(bad({ type: "file", file: "../secret" }));
  assert.ok(!bad({ url: "https://example.com/a", insecure: false }));
});

test("the templates take artist and title, and what arrives is never read as a placeholder or a command", () => {
  const made = compose(source({ ps_template: "{artist}", rt_template: "{artist} - {title} @ {station}", blocked_words: ["bad"] }),
    "The Band - Song {time} <b>BAD</b>\u0007", WHEN);
  assert.equal(made.ps, "The Band");
  assert.equal(made.radiotext, "The Band - Song {time} <b></b> @ WAVE");
  assert.equal(compose(source({ rt_template: "{artist} - {title}" }), "Only a title", WHEN).radiotext, "Only a title");
  assert.equal(compose(source({}), { artist: "Ana", title: "Uno" }, WHEN).radiotext, "Ana - Uno");
  const changed = source({ title_case: true, replacements: [{ from: "featuring", to: "ft." }] });
  assert.equal(compose(changed, "ANA FEATURING EVA - THE SONG'S END", WHEN).radiotext, "Ana ft. Eva - The Song's End");
});

test("a JSON answer over HTTP gives the text, only to an address that is allowed, and goes stale", async () => {
  let asked = "";
  const web = createHttpServer((request, response) => {
    asked = request.headers.authorization ?? "";
    if (request.url === "/moved") return void response.writeHead(302, { location: "/now" }).end();
    if (request.url === "/big") return void response.end("x".repeat(70_000));
    response.end(JSON.stringify({ now: [{ text: "Álvaro - Canción" }] }));
  });
  const port = await listen(web);
  try {
    const url = `http://127.0.0.1:${port}/now`;
    const closed = await test1(build(), source({ url, path: "now.0.text" }));
    assert.equal(closed.error, "host_not_allowed");
    const bench = build(HERE);
    const word = randomUUID();
    const made = await test1(bench, source({ url, path: "now.0.text", username: "u", password: word }));
    assert.equal(made.shown?.radiotext, "Alvaro - Cancion");
    assert.equal(asked, `Basic ${Buffer.from(`u:${word}`).toString("base64")}`);
    assert.equal((await test1(bench, source({ url: `http://127.0.0.1:${port}/moved` }))).error, "refused");
    assert.equal((await test1(bench, source({ url: `http://127.0.0.1:${port}/big` }))).error, "too_large");
    assert.equal((await test1(bench, source({ url, path: "now.3" }))).error, "path_not_found");

    put(bench, source({ url, path: "now.0.text", max_age_s: 10, fallback_rt: "Music", username: "u", password: word }));
    assert.equal(shown(bench).radiotext, "Music");
    await bench.system.rdsSources.tick();
    assert.equal(shown(bench).radiotext, "Alvaro - Cancion");
    assert.deepEqual(shown(bench).sourced, ["radiotext"]);
    bench.advance(11_000);
    assert.equal(shown(bench).radiotext, "Music");
    const view = JSON.stringify(bench.system.rdsSourcesView());
    assert.ok(!view.includes(word));
    assert.match(view, /"has_password":true/);
    // Saved again without the password it stays; towards another address it does not go.
    put(bench, source({ url, username: "u" }));
    assert.equal(bench.system.rdsSources.sources[0]?.password, word);
    put(bench, source({ url: `${url}?x`, username: "u" }));
    assert.equal(bench.system.rdsSources.sources[0]?.password, "");
  } finally {
    web.closeAllConnections();
    web.close();
  }
});

test("the title of an audio stream is read from its metadata", async () => {
  const meta = Buffer.alloc(48);
  meta.write("StreamTitle='Ana - Uno';");
  const web = createHttpServer((request, response) => {
    assert.equal(request.headers["icy-metadata"], "1");
    response.writeHead(200, { "icy-metaint": "16" });
    response.write(Buffer.concat([Buffer.alloc(16), Buffer.from([3]), meta, Buffer.alloc(16)]));
  });
  const port = await listen(web);
  try {
    const made = await test1(build(HERE), source({ type: "stream", url: `http://127.0.0.1:${port}/live`, ps_template: "{artist}" }));
    assert.equal(made.shown?.ps, "Ana");
    assert.equal(made.shown?.radiotext, "Ana - Uno");
  } finally {
    web.closeAllConnections();
    web.close();
  }
});

test("a watched file of the given folder, and nothing outside it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-src-"));
  try {
    const given = join(folder, "given");
    mkdirSync(given);
    writeFileSync(join(given, "now.txt"), "Ana - Uno\n");
    writeFileSync(join(folder, "outside.txt"), "private");
    const bench = build({ SYNWAVE_RDS_SOURCE_DIR: given });
    assert.equal((await test1(bench, source({ type: "file", file: "now.txt" }))).shown?.radiotext, "Ana - Uno");
    assert.equal((await test1(bench, source({ type: "file", file: "missing.txt" }))).error, "unreadable");
    assert.equal((await test1(build(), source({ type: "file", file: "now.txt" }))).error, "no_folder");
    try {
      symlinkSync(join(folder, "outside.txt"), join(given, "link.txt"));
      assert.equal((await test1(bench, source({ type: "file", file: "link.txt" }))).error, "unreadable");
    } catch (failure) {
      // A Windows account without the right to make links cannot set this case up.
      if ((failure as NodeJS.ErrnoException).code !== "EPERM") throw failure;
    }
  } finally {
    removeFolder(folder);
  }
});

/** A server that says one thing to whoever connects, and closes or not. */
const speaker = (bytes: Buffer | string, close = false): Server => createServer((socket: Socket) => {
  socket.on("error", () => {});
  if (close) socket.end(bytes);
  else socket.write(bytes);
});

test("a TCP server gives one line, as artist and title, as text or as JSON, in UTF-8 or Latin-1", async () => {
  const servers = [
    speaker("Ana\tUno\r\nBea - Dos\n"), speaker(Buffer.from("José - Canción\n", "latin1")), speaker("Ana - Tres", true),
    speaker('{"now":{"artist":"Ana","title":"Cuatro"}}\n'), speaker("x".repeat(5000)), speaker("", true),
  ];
  try {
    const at = await Promise.all(servers.map(async (server) => `tcp://127.0.0.1:${await listen(server)}`));
    const bench = build(HERE);
    const read = (index: number, changes: Partial<Source> = {}) => test1(bench, source({ type: "tcp", url: at[index] as string, ...changes }));
    assert.equal((await read(0, { ps_template: "{artist}" })).shown?.ps, "Ana");
    assert.equal((await read(0)).shown?.radiotext, "Ana - Uno");
    assert.equal((await read(1)).shown?.radiotext, "Jose - Cancion");
    assert.equal((await read(2)).shown?.radiotext, "Ana - Tres");
    assert.equal((await read(3, { path: "now" })).shown?.radiotext, "Ana - Cuatro");
    assert.equal((await read(4)).error, "too_large");
    assert.equal((await read(5)).error, "no_message");
    assert.equal((await test1(build(), source({ type: "tcp", url: at[0] as string }))).error, "host_not_allowed");
    put(bench, source({ type: "tcp", url: at[0] as string }));
    await bench.system.rdsSources.tick();
    assert.equal(shown(bench).radiotext, "Ana - Uno");
  } finally {
    for (const server of servers) server.close();
  }
});

test("a TCP address is a host and a port, and is said to be without TLS", () => {
  const bad = (changes: Partial<Source>) => "problems" in parseSource(source({ type: "tcp", ...changes }));
  assert.ok(!bad({ url: "tcp://192.0.2.1:5000" }));
  assert.ok(bad({ url: "tcp://192.0.2.1:5000", insecure: false }));
  for (const url of ["tcp://192.0.2.1", "tcp://192.0.2.1:0", "http://192.0.2.1:5000", "tcp://a:b@192.0.2.1:5000", "tcp://192.0.2.1:5000/path"]) {
    assert.ok(bad({ url }), url);
  }
});

test("the filters: whole words, brackets, short items and words that hide an item, all off as a source starts", () => {
  const made = (changes: Partial<Source>, value: unknown) => compose(source(changes), value, WHEN).radiotext;
  assert.equal(made({ blocked_words: ["art"] }, "Heart - Art of it"), "Heart - of it");
  assert.equal(made({}, "Ana - Uno (live [2])"), "Ana - Uno (live [2])");
  assert.equal(made({ strip_brackets: true }, "Ana - Uno (live [2]) [hq]"), "Ana - Uno");
  assert.equal(made({ min_chars: 10 }, "Ana - Uno"), "");
  assert.equal(made({ min_chars: 6 }, "Ana - Uno"), "Ana - Uno");
  assert.equal(made({ hide_words: ["advert"] }, "Shop - ADVERT now"), "");
  assert.equal(made({ hide_words: ["advert"] }, { artist: "Ana", title: "Advertising" }), "Ana - Advertising");
  assert.equal(made({ rt_template: "{title} ({artist})" }, "Only a title"), "Only a title");
  assert.ok("problems" in parseSource(source({ url: "https://example.com/a", min_chars: 65 })));
  assert.ok("problems" in parseSource(source({ url: "https://example.com/a", hide_words: [""] })));
});

/** A broker that accepts, takes a subscription and sends one message on the topic. */
function broker(topic: string, message: string): Server {
  return createServer((socket: Socket) => {
    socket.on("data", (chunk) => {
      const type = (chunk[0] as number) >> 4;
      if (type === 1) socket.write(Buffer.from([0x20, 2, 0, 0]));
      if (type === 8) {
        socket.write(Buffer.from([0x90, 3, chunk[2] as number, chunk[3] as number, 0]));
        const name = Buffer.from(topic);
        const body = Buffer.concat([Buffer.from([0, name.length]), name, Buffer.from(message)]);
        socket.write(Buffer.concat([Buffer.from([0x30, body.length]), body]));
      }
    });
    socket.on("error", () => {});
  });
}

test("a topic of a broker gives the text, for a test and while it runs", async () => {
  const server = broker("radio/now", JSON.stringify({ song: { artist: "Ana", title: "Dos" } }));
  const port = await listen(server);
  const bench = build(HERE);
  try {
    const wanted = source({ type: "mqtt", url: `mqtt://127.0.0.1:${port}`, topic: "radio/now", path: "song" });
    assert.equal((await test1(bench, wanted)).shown?.radiotext, "Ana - Dos");
    put(bench, wanted);
    await bench.system.rdsSources.tick();
    for (let i = 0; i < 100 && shown(bench).radiotext !== "Ana - Dos"; i += 1) await new Promise((done) => setTimeout(done, 20));
    assert.equal(shown(bench).radiotext, "Ana - Dos");
    // A source gives text and nothing else.
    assert.equal(shown(bench).ta, false);
  } finally {
    bench.system.rdsSources.stop();
    server.close();
  }
});

test("the routes: all may read, only who configures changes, sources start off and are kept without showing secrets", async () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-src-"));
  const bench = build({ SYNWAVE_DATA_DIR: folder });
  const server = createSynwaveServer(bench.api);
  const port = await new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));
  const call = async (role: "viewer" | "engineer" | null, path = "", body?: unknown) => {
    const answer = await fetch(`http://127.0.0.1:${port}/api/rds/sources${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(role === null ? {} : { authorization: `Bearer ${TOKENS[role]}` }), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: answer.status, body: (await answer.json()) as Record<string, any> };
  };
  try {
    assert.equal((await call(null)).status, 401);
    assert.deepEqual((await call("viewer")).body.data.sources, []);
    const word = randomUUID();
    const list = { base_revision: 0, sources: [{ ...NEW_SOURCE, id: "a", url: "https://example.invalid/now", username: "u", password: word }] };
    assert.equal((await call("viewer", "", list)).status, 403);
    assert.equal((await call("viewer", "/test", { source: list.sources[0] })).status, 403);
    const saved = await call("engineer", "", list);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.data.sources[0].status, "off");
    assert.ok(!JSON.stringify(saved.body).includes(word));
    assert.equal((await call("engineer", "", list)).body.error.code, "STALE_REVISION");
    assert.ok(readFileSync(join(folder, "rds-sources.json"), "utf8").includes(word));
    assert.equal(build({ SYNWAVE_DATA_DIR: folder }).system.rdsSources.sources.length, 1);
  } finally {
    server.closeAllConnections();
    server.close();
    removeFolder(folder);
  }
});
