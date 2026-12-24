// =============================================================================
// SYNWAVE - src/noticeSend.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// How a notice leaves by each channel. Each one only sends: nothing but the
// status of an answer is read, and no order can arrive. What a failure says is
// never kept: it may repeat an address, a user or a secret.
import { createHmac, randomUUID } from "node:crypto";
import { connect as tcpConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { EmailConfig, SyslogConfig, TelegramConfig } from "./noticeConfig.ts";
import type { NoticeBody } from "./noticeText.ts";

export const TIMEOUT_MS = 10_000;

/** status 0: no answer. refused: the other end says this notice will never be taken. */
export interface Outcome {
  ok: boolean;
  status: number;
  refused: boolean;
}

const DONE: Outcome = { ok: true, status: 0, refused: false };
const NO_ANSWER: Outcome = { ok: false, status: 0, refused: false };

export type Post = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string; redirect: "error"; signal: AbortSignal }) => Promise<{ status: number }>;

async function post(send: Post, url: string, headers: Record<string, string>, body: string): Promise<Outcome> {
  try {
    const { status } = await send(url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const ok = status >= 200 && status < 300;
    return { ok, status, refused: !ok && status >= 400 && status < 500 && status !== 408 && status !== 429 };
  } catch {
    return NO_ANSWER;
  }
}

export function sendWebhook(send: Post, url: string, key: string, notice: NoticeBody, sentAt: string): Promise<Outcome> {
  const body = JSON.stringify({ ...notice, sent_at: sentAt });
  return post(send, url, { "Content-Type": "application/json", "X-Synwave-Signature": `sha256=${createHmac("sha256", key).update(body).digest("hex")}` }, body);
}

export function sendTelegram(send: Post, config: TelegramConfig, chat: string, text: string): Promise<Outcome> {
  return post(send, `${config.api}/bot${config.token}/sendMessage`, { "Content-Type": "application/json" }, JSON.stringify({ chat_id: chat, text }));
}

function open(host: string, port: number, tls: boolean, ca: string | undefined): Socket {
  if (!tls) return tcpConnect({ host, port });
  return tlsConnect({ host, port, ...(isIP(host) === 0 ? { servername: host } : {}), ...(ca === undefined ? {} : { ca }) });
}

const SYSLOG_SEVERITY: Record<string, number> = { CRITICAL: 2, ERROR: 3, WARNING: 4, INFO: 6 };
/** Facility local0. */
const FACILITY = 16;

/** One message of RFC 5424; 32473 is the enterprise number that RFC 5612 keeps for examples, until the project has one. */
export function syslogMessage(notice: NoticeBody, unit: string): string {
  const escaped = (value: string) => value.replace(/[\\"\]]/g, "\\$&");
  const fields = (["event_id", "alarm_id", "code", "severity", "kind", "started_at", "omitted"] as const)
    .flatMap((name) => (notice[name] === undefined ? [] : [`${name}="${escaped(String(notice[name]))}"`]));
  const host = unit.replace(/[^\x21-\x7e]/g, "-").slice(0, 255) || "-";
  const priority = FACILITY * 8 + (SYSLOG_SEVERITY[notice.severity] ?? 6);
  return `<${priority}>1 ${notice.at} ${host} synwave-server - ${notice.kind} [synwave@32473 ${fields.join(" ")} simulated="true"] `
    + `${notice.code ?? "TEST"} ${notice.severity} ${notice.kind} (simulated)`;
}

/** Over TLS with the length in front of each message (RFC 5425). The protocol has no answer. */
export function sendSyslog(config: SyslogConfig, message: string): Promise<Outcome> {
  return new Promise((resolve) => {
    const socket = open(config.host, config.port, config.tls, config.ca);
    const failed = () => {
      socket.destroy();
      resolve(NO_ANSWER);
    };
    socket.setTimeout(TIMEOUT_MS, failed);
    socket.on("error", failed);
    socket.once(config.tls ? "secureConnect" : "connect", () => {
      socket.end(`${Buffer.byteLength(message)} ${message}`, () => resolve(DONE));
    });
    // Nothing is expected back; reading lets the connection close.
    socket.resume();
  });
}

class SmtpRefusal extends Error {
  readonly status: number;
  constructor(status: number) {
    super("refused");
    this.status = status;
  }
}

/** Reads the replies of a mail server, one at a time. */
function replies(socket: Socket): () => Promise<number> {
  let buffer = "";
  let broken = false;
  let wake: (() => void) | null = null;
  const stop = () => {
    broken = true;
    wake?.();
  };
  socket.on("data", (data: Buffer) => {
    buffer += data.toString("latin1");
    if (buffer.length > 16_384) socket.destroy();
    wake?.();
  });
  socket.on("error", stop);
  socket.on("close", stop);
  return async () => {
    for (;;) {
      const found = /^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\r?\n/.exec(buffer);
      if (found !== null) {
        buffer = buffer.slice(found[0].length);
        return Number(found[1]);
      }
      if (broken) throw new SmtpRefusal(0);
      await new Promise<void>((resolve) => { wake = resolve; });
      wake = null;
    }
  };
}

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

/** A header of any language, in pieces short enough for a mail server (RFC 2047). */
function header(text: string): string {
  const letters = [...text];
  const pieces: string[] = [];
  for (let from = 0; from < letters.length; from += 12) pieces.push(`=?UTF-8?B?${base64(letters.slice(from, from + 12).join(""))}?=`);
  return pieces.join("\r\n ");
}

export function mailMessage(config: EmailConfig, to: string[], subject: string, text: string, date: Date): string {
  const body = base64(text.replaceAll("\n", "\r\n")).replace(/.{76}/g, "$&\r\n");
  return [
    `From: <${config.from}>`, `To: ${to.map((address) => `<${address}>`).join(", ")}`, `Subject: ${header(subject)}`,
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`, `Message-ID: <${randomUUID()}@synwave.invalid>`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "Auto-Submitted: auto-generated",
    "", body,
  ].join("\r\n");
}

async function converse(config: EmailConfig, to: string[], message: string, sockets: Socket[]): Promise<void> {
  const connect = (socket: Socket) => {
    sockets.push(socket);
    return { socket, reply: replies(socket) };
  };
  let link = connect(open(config.host, config.port, config.security === "tls", config.ca));
  const expect = async (first: number) => {
    const status = await link.reply();
    if (Math.floor(status / 100) !== first) throw new SmtpRefusal(status);
  };
  const command = async (line: string, first = 2) => {
    link.socket.write(`${line}\r\n`);
    await expect(first);
  };
  await expect(2);
  await command("EHLO synwave.invalid");
  if (config.security === "starttls") {
    await command("STARTTLS");
    const plain = link.socket;
    plain.removeAllListeners("data");
    link = connect(tlsConnect({
      socket: plain, ...(isIP(config.host) === 0 ? { servername: config.host } : { host: config.host }),
      ...(config.ca === undefined ? {} : { ca: config.ca }),
    }));
    await command("EHLO synwave.invalid");
  }
  if (config.username !== "") await command(`AUTH PLAIN ${base64(`\0${config.username}\0${config.password}`)}`);
  await command(`MAIL FROM:<${config.from}>`);
  for (const address of to) await command(`RCPT TO:<${address}>`);
  await command("DATA", 3);
  await command(`${message}\r\n.`);
  // The server closes; one that does not is not waited for.
  link.socket.setTimeout(TIMEOUT_MS, () => sockets.forEach((socket) => socket.destroy()));
  link.socket.end("QUIT\r\n");
}

export async function sendMail(config: EmailConfig, to: string[], subject: string, text: string, date: Date): Promise<Outcome> {
  const sockets: Socket[] = [];
  const limit = setTimeout(() => sockets.forEach((socket) => socket.destroy()), TIMEOUT_MS);
  try {
    await converse(config, to, mailMessage(config, to, subject, text, date), sockets);
    return DONE;
  } catch (error) {
    const status = error instanceof SmtpRefusal ? error.status : 0;
    sockets.forEach((socket) => socket.destroy());
    // Only a message or an address that will never be taken: a wrong password may be put right.
    return { ok: false, status, refused: status >= 550 && status <= 554 };
  } finally {
    clearTimeout(limit);
  }
}
