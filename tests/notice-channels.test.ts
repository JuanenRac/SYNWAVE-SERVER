// =============================================================================
// SYNWAVE - tests/notice-channels.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Syslog, e-mail and Telegram against stand-ins on this computer: nothing is
// sent anywhere. The secrets and the certificate are made up for each run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer as createTcp, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createServer as createTls, TLSSocket } from "node:tls";
import { loadConfig } from "../src/config.ts";
import { anyChannel } from "../src/noticeConfig.ts";
import { syslogMessage } from "../src/noticeSend.ts";
import { textOf } from "../src/noticeText.ts";
import { Notices } from "../src/notices.ts";
import { build, data, error, resource } from "./helpers.ts";

const PASSWORD = `pw-${randomUUID()}`;
const TOKEN = `123456:${randomUUID().replaceAll("-", "")}`;

async function listen(context: TestContext, server: Server): Promise<string> {
  const open = new Set<Socket>();
  server.on("connection", (socket) => open.add(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => {
    open.forEach((socket) => socket.destroy());
    server.close();
  });
  return String((server.address() as AddressInfo).port);
}

const until = async (condition: () => boolean) => {
  for (let turn = 0; turn < 500 && !condition(); turn += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition(), "the stand-in did not receive it");
};

interface Mail {
  commands: string[];
  body: string;
}

/** A mail server that keeps what it is told; `answers` changes the reply to a command. */
function smtp(mails: Mail[], answers: Record<string, string> = {}, tls?: { key: string; cert: string }) {
  return (first: Socket) => {
    const mail: Mail = { commands: [], body: "" };
    let inData = false;
    let buffer = "";
    const serve = (socket: Socket) => {
      socket.on("error", () => socket.destroy());
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (inData) {
            if (line === ".") {
              inData = false;
              mails.push(mail);
              socket.write(`${answers["."] ?? "250 taken"}\r\n`);
            } else mail.body += `${line}\n`;
            continue;
          }
          mail.commands.push(line);
          const verb = (line.split(/[ :]/)[0] as string).toUpperCase();
          if (verb === "STARTTLS" && tls !== undefined) {
            socket.removeAllListeners("data");
            socket.write("220 go ahead\r\n");
            serve(new TLSSocket(socket, { isServer: true, ...tls }));
            return;
          }
          if (verb === "DATA") {
            inData = true;
            socket.write("354 go on\r\n");
          } else if (verb === "QUIT") socket.end("221 bye\r\n");
          else socket.write(`${answers[verb] ?? (verb === "EHLO" ? "250-stand-in\r\n250 AUTH PLAIN" : "250 ok")}\r\n`);
        }
      });
    };
    serve(first);
    first.write("220 stand-in\r\n");
  };
}

const bodyOf = (mail: Mail) => Buffer.from(mail.body.slice(mail.body.indexOf("\n\n") + 2), "base64").toString("utf8");

const mailEnv = (port: string, more: Record<string, string> = {}) => ({
  SYNWAVE_NOTICE_SMTP_HOST: "127.0.0.1", SYNWAVE_NOTICE_SMTP_PORT: port, SYNWAVE_NOTICE_SMTP_SECURITY: "none",
  SYNWAVE_NOTICE_SMTP_FROM: "unit@example.invalid", SYNWAVE_NOTICE_SMTP_TO: "one@example.invalid, two@example.invalid", ...more,
});

function hub(env: Record<string, string>) {
  const bench = build(env);
  const notices = new Notices(bench.system, bench.system.config.notices);
  const channel = (id: string) => notices.view().channels.find((item) => item.id === id)!;
  return { bench, notices, channel };
}

/** Keeps what the console is told, to look for secrets in it. */
function consoleOf(context: TestContext): string[] {
  const lines: string[] = [];
  context.mock.method(console, "error", (...args: unknown[]) => void lines.push(args.join(" ")));
  return lines;
}

test("every channel is off unless configured", () => {
  assert.equal(anyChannel(loadConfig({}).notices), false);
  const bench = build();
  const view = data(bench.get("/api/v1/notifications"));
  assert.deepEqual(view.channels.map((item: { id: string; enabled: boolean }) => [item.id, item.enabled]),
    [["webhook", false], ["syslog", false], ["email", false], ["telegram", false]]);
  const answer = bench.post("/api/v1/notifications/test", "administrator",
    bench.command("administrator", "notifications.test", "email", { channel: "email" }));
  assert.equal(error(answer).code, "INVALID_STATE");
});

test("an alarm goes by e-mail with the password from a file, in the chosen language and marked as simulated", async (context) => {
  const mails: Mail[] = [];
  const port = await listen(context, createTcp(smtp(mails)));
  const dir = mkdtempSync(join(tmpdir(), "synwave-mail-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "password");
  writeFileSync(file, `${PASSWORD}\n`);
  const { bench, notices, channel } = hub(mailEnv(port, {
    SYNWAVE_NOTICE_SMTP_USERNAME: "unit", SYNWAVE_NOTICE_SMTP_PASSWORD_FILE: file, SYNWAVE_NOTICE_LANGUAGE: "es", SYNWAVE_NOTICE_NAME: "Estación",
  }));
  bench.fault("critical_fault");
  await notices.flush();
  assert.equal(mails.length, 1);
  const [mail] = mails as [Mail];
  assert.ok(mail.commands.includes(`AUTH PLAIN ${Buffer.from(`\0unit\0${PASSWORD}`).toString("base64")}`));
  assert.deepEqual(mail.commands.filter((line) => line.startsWith("RCPT")), ["RCPT TO:<one@example.invalid>", "RCPT TO:<two@example.invalid>"]);
  assert.match(mail.body, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(bodyOf(mail), /Alarma: Fallo crítico simulado \(CRITICAL\) \[simulado\]/);
  assert.match(bodyOf(mail), /Código: SIM_CRITICAL_FAULT/);
  assert.equal(channel("email").sent, 1);
  assert.ok(!JSON.stringify(data(bench.get("/api/v1/notifications"))).includes(PASSWORD));
});

test("a mail server that refuses is tried again, and neither its words nor the password are kept", async (context) => {
  const mails: Mail[] = [];
  const port = await listen(context, createTcp(smtp(mails, { AUTH: `535 bad password ${PASSWORD}` })));
  const lines = consoleOf(context);
  const { bench, notices, channel } = hub(mailEnv(port, { SYNWAVE_NOTICE_SMTP_USERNAME: "unit", SYNWAVE_NOTICE_SMTP_PASSWORD: PASSWORD }));
  bench.fault("critical_fault");
  await notices.flush();
  assert.equal(channel("email").waiting, 1);
  assert.equal(channel("email").last_error, "status 535");
  assert.equal(lines.join("\n"), "notice not delivered by email (status 535)");
});

test("syslog gets every alarm as RFC 5424 with the length in front", async (context) => {
  const received: string[] = [];
  const port = await listen(context, createTcp((socket) => {
    let text = "";
    socket.on("data", (chunk) => { text += chunk.toString("utf8"); });
    socket.on("end", () => received.push(text));
  }));
  const { bench, notices } = hub({
    SYNWAVE_NOTICE_SYSLOG_HOST: "127.0.0.1", SYNWAVE_NOTICE_SYSLOG_PORT: port, SYNWAVE_NOTICE_SYSLOG_SECURITY: "none",
    SYNWAVE_NOTICE_NAME: "Station 1",
  });
  bench.fault("sensor_fault");
  await notices.flush();
  await until(() => received.length === 1);
  const [length, ...rest] = (received[0] as string).split(" ");
  const message = rest.join(" ");
  assert.equal(Number(length), Buffer.byteLength(message));
  assert.match(message, /^<132>1 2000-01-01T00:00:00\.000Z Station-1 synwave-server - raised \[synwave@32473 .*code="SIM_SENSOR_FAULT".*simulated="true"\]/);
  assert.match(syslogMessage({ kind: "test", event_id: 'a"]\\', severity: "CRITICAL", at: "t", simulated: true }, "u"), /^<130>1 .*event_id="a\\"\\]\\\\"/);
});

test("Telegram is told chat by chat, and only the chat that failed is tried again", async (context) => {
  const calls: { url: string; body: { chat_id: string; text: string } }[] = [];
  const answers = [200, 500, 200];
  const port = await listen(context, createHttp((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => {
      calls.push({ url: request.url as string, body: JSON.parse(text) });
      response.writeHead(answers.shift() ?? 200).end("{}");
    });
  }));
  const lines = consoleOf(context);
  const { bench, notices, channel } = hub({
    SYNWAVE_NOTICE_TELEGRAM_CHAT_ID: "11,22", SYNWAVE_NOTICE_TELEGRAM_TOKEN: TOKEN, SYNWAVE_NOTICE_TELEGRAM_API_URL: `http://127.0.0.1:${port}/`,
  });
  bench.fault("critical_fault");
  await notices.flush();
  assert.equal(channel("telegram").waiting, 1);
  bench.advance(10_000);
  await notices.flush();
  assert.deepEqual(calls.map((call) => call.body.chat_id), ["11", "22", "22"]);
  assert.equal(calls[0]?.url, `/bot${TOKEN}/sendMessage`);
  assert.match(calls[0]?.body.text as string, /Alarm: Simulated critical fault \(CRITICAL\) \[simulated\]/);
  assert.equal(channel("telegram").sent, 1);
  assert.ok(!`${lines.join("\n")}${JSON.stringify(data(bench.get("/api/v1/notifications")))}`.includes(TOKEN));
});

function telegramStandIn() {
  const sent: { chat_id: string; text: string }[] = [];
  const server = createHttp((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => {
      sent.push(JSON.parse(text));
      response.writeHead(200).end("{}");
    });
  });
  return { sent, server };
}

test("a critical alarm nobody acknowledges is told again, also to those of the escalation, and no more once seen", async (context) => {
  const { sent, server } = telegramStandIn();
  const port = await listen(context, server);
  const { bench, notices } = hub({
    SYNWAVE_NOTICE_TELEGRAM_CHAT_ID: "11", SYNWAVE_NOTICE_TELEGRAM_TOKEN: TOKEN, SYNWAVE_NOTICE_TELEGRAM_API_URL: `http://127.0.0.1:${port}`,
    SYNWAVE_NOTICE_TELEGRAM_ESCALATE_CHAT_ID: "99", SYNWAVE_NOTICE_ESCALATE_MINUTES: "5", SYNWAVE_NOTICE_ESCALATE_TIMES: "2",
  });
  bench.fault("critical_fault");
  await notices.flush();
  const after = async (ms: number) => {
    bench.advance(ms);
    await notices.flush();
    return sent.length;
  };
  assert.equal(await after(299_000), 1);
  assert.equal(await after(1000), 3);
  assert.deepEqual(sent.map((message) => message.chat_id), ["11", "11", "99"]);
  assert.match(sent[2]?.text as string, /Alarm not acknowledged/);
  assert.equal(await after(300_000), 5);
  assert.equal(await after(3_600_000), 5);

  const other = hub({
    SYNWAVE_NOTICE_TELEGRAM_CHAT_ID: "11", SYNWAVE_NOTICE_TELEGRAM_TOKEN: TOKEN, SYNWAVE_NOTICE_TELEGRAM_API_URL: `http://127.0.0.1:${port}`,
    SYNWAVE_NOTICE_ESCALATE_MINUTES: "5",
  });
  sent.length = 0;
  other.bench.fault("critical_fault");
  await other.notices.flush();
  const id = other.bench.system.activeAlarm("SIM_CRITICAL_FAULT")!.alarm_id;
  other.bench.system.acknowledge(id, "operator-1");
  other.bench.advance(600_000);
  await other.notices.flush();
  assert.equal(sent.length, 1);
});

test("no more than the limit of a minute leaves, and the rest waits", async (context) => {
  const { sent, server } = telegramStandIn();
  const port = await listen(context, server);
  const { bench, notices } = hub({
    SYNWAVE_NOTICE_TELEGRAM_CHAT_ID: "11", SYNWAVE_NOTICE_TELEGRAM_TOKEN: TOKEN, SYNWAVE_NOTICE_TELEGRAM_API_URL: `http://127.0.0.1:${port}`,
    SYNWAVE_NOTICE_PER_MINUTE: "2",
  });
  for (let index = 0; index < 3; index += 1) notices.test("telegram");
  await notices.flush();
  assert.equal(sent.length, 2);
  bench.advance(60_000);
  await notices.flush();
  assert.equal(sent.length, 3);
});

test("an administrator queues a test notice; others may only look", async (context) => {
  const mails: Mail[] = [];
  const port = await listen(context, createTcp(smtp(mails)));
  const { bench, notices } = hub(mailEnv(port));
  const ask = (role: "engineer" | "administrator", channel: string) =>
    bench.post("/api/v1/notifications/test", role, bench.command(role, "notifications.test", channel, { channel }));
  assert.equal(ask("engineer", "email").status, 403);
  assert.equal(error(ask("administrator", "fax")).code, "INVALID_SCHEMA");
  assert.deepEqual(resource(ask("administrator", "email")), { channel: "email", queued: true });
  await notices.flush();
  assert.match(bodyOf(mails[0] as Mail), /Test notice \[simulated\]/);
  assert.equal(bench.get("/api/v1/notifications", "viewer").status, 200);
});

test("the configuration of the channels refuses clear text to other computers and never repeats a value", () => {
  const bad = (env: Record<string, string>, pattern: RegExp) => assert.throws(() => loadConfig(env), (thrown: Error) => {
    assert.match(thrown.message, pattern);
    assert.ok(!thrown.message.includes(PASSWORD));
    return true;
  });
  const remote = mailEnv("25", { SYNWAVE_NOTICE_SMTP_HOST: "mail.example.invalid" });
  bad(remote, /must be tls or starttls/);
  bad({ ...remote, SYNWAVE_NOTICE_SMTP_SECURITY: "tls", SYNWAVE_NOTICE_SMTP_PASSWORD: PASSWORD }, /go together/);
  bad(mailEnv("25", { SYNWAVE_NOTICE_SMTP_TO: "a@b\r\nRCPT TO:<x@y>" }), /SMTP_TO/);
  bad({ SYNWAVE_NOTICE_SMTP_PASSWORD: PASSWORD, ...mailEnv("25", { SYNWAVE_NOTICE_SMTP_PASSWORD_FILE: "x" }) }, /not both/);
  bad({ SYNWAVE_NOTICE_SYSLOG_HOST: "logs.example.invalid", SYNWAVE_NOTICE_SYSLOG_SECURITY: "none" }, /must be tls/);
  bad({ SYNWAVE_NOTICE_TELEGRAM_CHAT_ID: "11" }, /bot token/);
  bad({ SYNWAVE_NOTICE_TELEGRAM_CHAT_ID: "11", SYNWAVE_NOTICE_TELEGRAM_TOKEN: TOKEN, SYNWAVE_NOTICE_TELEGRAM_API_URL: "http://example.invalid" }, /must be https/);
  bad({ SYNWAVE_NOTICE_LANGUAGE: "xx" }, /LANGUAGE/);
  assert.equal(loadConfig(remote.SYNWAVE_NOTICE_SMTP_HOST ? { ...remote, SYNWAVE_NOTICE_SMTP_SECURITY: "starttls" } : {}).notices.email?.security, "starttls");
  for (const language of ["en", "es", "de", "fr", "it", "ja", "zh", "pt"] as const) {
    const { subject } = textOf({ kind: "raised", event_id: "e", code: "NOTIFY_CHANNEL_FAILED", severity: "WARNING", at: "t", simulated: true }, "u", language);
    assert.ok(!subject.includes("NOTIFY_CHANNEL_FAILED"), language);
  }
});

let openssl = true;
try {
  execFileSync("openssl", ["version"], { stdio: "ignore" });
} catch {
  openssl = false;
}

test("e-mail and syslog over TLS only reach a server the authority vouches for", { skip: openssl ? false : "openssl is not here" }, async (context) => {
  const dir = mkdtempSync(join(tmpdir(), "synwave-notice-tls-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = join(dir, "openssl.cnf");
  writeFileSync(settings, "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n");
  const certificate = (name: string) => {
    const paths = { key: join(dir, `${name}.key`), cert: join(dir, `${name}.pem`) };
    execFileSync("openssl", ["req", "-config", settings, "-extensions", "ca", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
      "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", paths.key, "-out", paths.cert], { stdio: "ignore" });
    return paths;
  };
  const own = certificate("own");
  const other = certificate("other");
  const tls = { key: readFileSync(own.key, "utf8"), cert: readFileSync(own.cert, "utf8") };
  consoleOf(context);

  const mails: Mail[] = [];
  const implicit = await listen(context, createTls(tls, smtp(mails)));
  const upgraded = await listen(context, createTcp(smtp(mails, {}, tls)));
  const logs: string[] = [];
  const syslog = await listen(context, createTls(tls, (socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => logs.push(chunk.toString("utf8")));
  }));

  for (const [security, port] of [["tls", implicit], ["starttls", upgraded]] as const) {
    const env = (ca: string) => mailEnv(port, {
      SYNWAVE_NOTICE_SMTP_SECURITY: security, SYNWAVE_NOTICE_SMTP_CA_FILE: ca, SYNWAVE_NOTICE_SYSLOG_HOST: "127.0.0.1",
      SYNWAVE_NOTICE_SYSLOG_PORT: syslog, SYNWAVE_NOTICE_SYSLOG_CA_FILE: ca,
    });
    const wrong = hub(env(other.cert));
    wrong.notices.test("email");
    wrong.notices.test("syslog");
    const before = [mails.length, logs.length];
    await wrong.notices.flush();
    assert.deepEqual([mails.length, logs.length], before, security);
    assert.equal(wrong.channel("email").last_error, "no answer");

    const right = hub(env(own.cert));
    right.notices.test("email");
    right.notices.test("syslog");
    await right.notices.flush();
    assert.equal(right.channel("email").sent, 1, security);
    await until(() => logs.length > (before[1] as number));
  }
  assert.equal(mails.length, 2);
});
