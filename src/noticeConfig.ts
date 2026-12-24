// =============================================================================
// SYNWAVE - src/noticeConfig.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The channels that tell of alarms, read from the environment. Every channel is
// off until its address is given. No error repeats a value: it may be a secret.
// Outside this computer every channel is encrypted.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { SEVERITIES, type Severity } from "./contract.ts";

export const CHANNEL_IDS = ["webhook", "syslog", "email", "telegram"] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];
export const LANGUAGES = ["en", "es", "de", "fr", "it", "ja", "zh", "pt"] as const;
export type Language = (typeof LANGUAGES)[number];

export interface SyslogConfig {
  host: string;
  port: number;
  /** false only towards this computer. */
  tls: boolean;
  ca?: string;
}

export interface EmailConfig {
  host: string;
  port: number;
  /** "none" only towards this computer. */
  security: "tls" | "starttls" | "none";
  ca?: string;
  username: string;
  password: string;
  from: string;
  to: string[];
  /** Told as well when an alarm is escalated. */
  escalateTo: string[];
}

export interface TelegramConfig {
  /** Address of the bot API, without the token. */
  api: string;
  token: string;
  chats: string[];
  escalateChats: string[];
}

export interface NoticeConfig {
  /** The signed webhook; empty: no webhook. */
  url: string;
  /** Signs the body of the webhook (HMAC-SHA-256). */
  key: string;
  /** Least severity told to the webhook, by e-mail and by Telegram; syslog gets every alarm. */
  minSeverity: Severity;
  syslog?: SyslogConfig;
  email?: EmailConfig;
  telegram?: TelegramConfig;
  /** Language of the texts for people. */
  language?: Language;
  /** How the unit is called in a notice. */
  name?: string;
  /** A critical alarm that nobody acknowledges is told again after this time; 0 or absent: never. */
  escalateMs?: number;
  /** Most times one alarm is told again. */
  escalateTimes?: number;
  /** Most messages a minute by e-mail and by Telegram; 0: no limit. */
  perMinute?: number;
}

type Env = Record<string, string | undefined>;

const HERE = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
const MAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}$/;
const RECIPIENTS_MAX = 10;

function whole(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name] ?? "";
  const value = raw === "" ? fallback : /^[0-9]{1,9}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

/** A secret, from the variable or from the file that the variable with _FILE names; never both. */
function secret(env: Env, name: string): string {
  const direct = env[name] ?? "";
  const file = env[`${name}_FILE`] ?? "";
  if (direct !== "" && file !== "") throw new Error(`give ${name} or ${name}_FILE, not both`);
  if (file === "") return direct;
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    throw new Error(`${name}_FILE cannot be read`);
  }
}

function authority(env: Env, name: string): { ca?: string } {
  const path = env[name] ?? "";
  if (path === "") return {};
  try {
    const pem = readFileSync(path, "utf8");
    new X509Certificate(pem);
    return { ca: pem };
  } catch {
    throw new Error(`${name} is not a certificate in PEM that can be read`);
  }
}

function hostOf(value: string, name: string): string {
  if (!/^[A-Za-z0-9.:_-]{1,253}$/.test(value)) throw new Error(`${name} is not a host name or an address`);
  return value;
}

function list(env: Env, name: string, pattern: RegExp): string[] {
  const items = (env[name] ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if (items.length > RECIPIENTS_MAX || !items.every((item) => pattern.test(item))) {
    throw new Error(`${name} must hold up to ${RECIPIENTS_MAX} valid entries separated by commas`);
  }
  return items;
}

/** https, or http to this computer; no user or password in it. */
function webAddress(value: string, name: string): URL {
  let address: URL;
  try {
    address = new URL(value);
  } catch {
    throw new Error(`${name} is not an address`);
  }
  if (address.protocol !== "https:" && !(address.protocol === "http:" && HERE.has(address.hostname))) {
    throw new Error(`${name} must be https, or http to this computer`);
  }
  if (address.username !== "" || address.password !== "") throw new Error(`${name} cannot carry a user or a password`);
  return address;
}

function webhookFrom(env: Env): { url: string; key: string } {
  const url = env.SYNWAVE_NOTICE_WEBHOOK_URL ?? "";
  if (url === "") return { url, key: "" };
  webAddress(url, "SYNWAVE_NOTICE_WEBHOOK_URL");
  let key: string;
  try {
    key = readFileSync(env.SYNWAVE_NOTICE_KEY_FILE ?? "", "utf8").trim();
  } catch {
    throw new Error("SYNWAVE_NOTICE_KEY_FILE cannot be read; a webhook needs a key to sign with");
  }
  if (key.length < 16) throw new Error("SYNWAVE_NOTICE_KEY_FILE must hold 16 characters or more");
  return { url, key };
}

function syslogFrom(env: Env): SyslogConfig | undefined {
  const given = env.SYNWAVE_NOTICE_SYSLOG_HOST ?? "";
  if (given === "") return undefined;
  const host = hostOf(given, "SYNWAVE_NOTICE_SYSLOG_HOST");
  const security = env.SYNWAVE_NOTICE_SYSLOG_SECURITY || "tls";
  if (security !== "tls" && !(security === "none" && HERE.has(host))) {
    throw new Error("SYNWAVE_NOTICE_SYSLOG_SECURITY must be tls, or none towards this computer");
  }
  return {
    host, port: whole(env, "SYNWAVE_NOTICE_SYSLOG_PORT", 6514, 1, 65535), tls: security === "tls",
    ...authority(env, "SYNWAVE_NOTICE_SYSLOG_CA_FILE"),
  };
}

function emailFrom(env: Env): EmailConfig | undefined {
  const given = env.SYNWAVE_NOTICE_SMTP_HOST ?? "";
  if (given === "") return undefined;
  const host = hostOf(given, "SYNWAVE_NOTICE_SMTP_HOST");
  const security = env.SYNWAVE_NOTICE_SMTP_SECURITY || "tls";
  if (security !== "tls" && security !== "starttls" && !(security === "none" && HERE.has(host))) {
    throw new Error("SYNWAVE_NOTICE_SMTP_SECURITY must be tls or starttls, or none towards this computer");
  }
  const username = env.SYNWAVE_NOTICE_SMTP_USERNAME ?? "";
  const password = secret(env, "SYNWAVE_NOTICE_SMTP_PASSWORD");
  if ((username === "") !== (password === "")) throw new Error("the SMTP user name and password go together");
  const from = env.SYNWAVE_NOTICE_SMTP_FROM ?? "";
  if (!MAIL.test(from)) throw new Error("SYNWAVE_NOTICE_SMTP_FROM must be an e-mail address");
  const to = list(env, "SYNWAVE_NOTICE_SMTP_TO", MAIL);
  if (to.length === 0) throw new Error("SYNWAVE_NOTICE_SMTP_TO is needed");
  return {
    host, port: whole(env, "SYNWAVE_NOTICE_SMTP_PORT", security === "tls" ? 465 : 587, 1, 65535), security,
    ...authority(env, "SYNWAVE_NOTICE_SMTP_CA_FILE"), username, password, from, to,
    escalateTo: list(env, "SYNWAVE_NOTICE_SMTP_ESCALATE_TO", MAIL),
  };
}

function telegramFrom(env: Env): TelegramConfig | undefined {
  const chat = /^(-?[0-9]{1,20}|@[A-Za-z0-9_]{5,32})$/;
  const chats = list(env, "SYNWAVE_NOTICE_TELEGRAM_CHAT_ID", chat);
  if (chats.length === 0) return undefined;
  const token = secret(env, "SYNWAVE_NOTICE_TELEGRAM_TOKEN");
  if (!/^[A-Za-z0-9:_-]{10,100}$/.test(token)) {
    throw new Error("Telegram needs a bot token in SYNWAVE_NOTICE_TELEGRAM_TOKEN or SYNWAVE_NOTICE_TELEGRAM_TOKEN_FILE");
  }
  const api = env.SYNWAVE_NOTICE_TELEGRAM_API_URL || "https://api.telegram.org";
  webAddress(api, "SYNWAVE_NOTICE_TELEGRAM_API_URL");
  return { api: api.replace(/\/+$/, ""), token, chats, escalateChats: list(env, "SYNWAVE_NOTICE_TELEGRAM_ESCALATE_CHAT_ID", chat) };
}

export function noticesFrom(env: Env): NoticeConfig {
  const minSeverity = (env.SYNWAVE_NOTICE_MIN_SEVERITY || "ERROR") as Severity;
  if (!SEVERITIES.includes(minSeverity)) throw new Error(`SYNWAVE_NOTICE_MIN_SEVERITY must be one of ${SEVERITIES.join(", ")}`);
  const language = (env.SYNWAVE_NOTICE_LANGUAGE || "en") as Language;
  if (!LANGUAGES.includes(language)) throw new Error(`SYNWAVE_NOTICE_LANGUAGE must be one of ${LANGUAGES.join(", ")}`);
  const name = env.SYNWAVE_NOTICE_NAME || "SYNWAVE";
  if (name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error("SYNWAVE_NOTICE_NAME must be up to 64 characters in one line");
  const syslog = syslogFrom(env);
  const email = emailFrom(env);
  const telegram = telegramFrom(env);
  return {
    ...webhookFrom(env), minSeverity, language, name,
    ...(syslog === undefined ? {} : { syslog }),
    ...(email === undefined ? {} : { email }),
    ...(telegram === undefined ? {} : { telegram }),
    escalateMs: whole(env, "SYNWAVE_NOTICE_ESCALATE_MINUTES", 0, 0, 1440) * 60_000,
    escalateTimes: whole(env, "SYNWAVE_NOTICE_ESCALATE_TIMES", 3, 1, 100),
    perMinute: whole(env, "SYNWAVE_NOTICE_PER_MINUTE", 10, 0, 1000),
  };
}

export function anyChannel(config: NoticeConfig): boolean {
  return config.url !== "" || config.syslog !== undefined || config.email !== undefined || config.telegram !== undefined;
}
