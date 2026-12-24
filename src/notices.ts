// =============================================================================
// SYNWAVE - src/notices.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Tells people and other systems that an alarm was raised or closed: a signed
// webhook, syslog, e-mail and Telegram, each with its own queue, and a second
// notice of a critical alarm that nobody acknowledges. Every channel is off
// unless configured. It only sends: no order can arrive this way, and nothing
// waits for a notice. The queues are in memory.
import { randomUUID } from "node:crypto";
import { SEVERITIES, type Severity } from "./contract.ts";
import { CHANNEL_IDS, type ChannelId, type NoticeConfig } from "./noticeConfig.ts";
import { sendMail, sendSyslog, sendTelegram, sendWebhook, syslogMessage, type Outcome, type Post } from "./noticeSend.ts";
import { textOf, type Kind, type NoticeBody } from "./noticeText.ts";
import type { Alarm, Event, System } from "./system.ts";

export { SEVERITIES };
export type { NoticeConfig, Post };
export const QUEUE_MAX = 100;
/** Waits between attempts; after the last one, every hour. */
export const RETRY_MS = [10_000, 30_000, 60_000, 300_000, 900_000, 3_600_000];
/** A notice not delivered in this time is dropped. */
export const EXPIRE_MS = 7 * 24 * 3_600_000;
/** After failing this long, the alarm NOTIFY_CHANNEL_FAILED is raised. */
export const FAILING_MS = 3_600_000;

interface Notice {
  body: NoticeBody;
  severity: Severity;
  queuedAt: number;
  /** Who is still to be told. */
  pending: string[];
}

interface Transport {
  id: ChannelId;
  minSeverity: Severity;
  /** Most messages a minute; 0: no limit. */
  perMinute: number;
  /** Who is told; `escalated` adds those of the escalation. */
  recipients(escalated: boolean): string[];
  /** Sends to the first of `pending`, or to all of them at once; says how many it took care of. */
  send(body: NoticeBody, pending: string[]): Promise<Outcome & { took: number }>;
}

export interface ChannelView {
  id: ChannelId;
  enabled: boolean;
  waiting: number;
  sent: number;
  dropped: number;
  failing: boolean;
  last_sent_at: string | null;
  /** The status of the last failure, without what the other end said. */
  last_error: string | null;
}

export interface NoticesView {
  min_severity: Severity;
  escalate_minutes: number;
  channels: ChannelView[];
}

class Channel {
  readonly queue: Notice[] = [];
  /** Alarms whose start was told: only those have their end told. */
  readonly told = new Set<string>();
  private attempts = 0;
  private nextAt = 0;
  private failingSince: number | null = null;
  private sending = false;
  private readonly recent: number[] = [];
  private omitted = 0;
  private lastSentAt: string | null = null;
  private lastError: string | null = null;
  failing = false;
  sent = 0;
  dropped = 0;

  constructor(private readonly system: System, readonly transport: Transport) {}

  get broken(): boolean {
    return this.failingSince !== null;
  }

  add(body: NoticeBody): void {
    this.queue.push({
      body, severity: body.severity as Severity, queuedAt: this.system.clock.mono(),
      pending: this.transport.recipients(body.kind === "escalated"),
    });
    if (this.queue.length > QUEUE_MAX) {
      // Full: the oldest of the least severe goes first, and it is counted.
      const least = Math.min(...this.queue.map((notice) => SEVERITIES.indexOf(notice.severity)));
      this.queue.splice(this.queue.findIndex((notice) => SEVERITIES.indexOf(notice.severity) === least), 1);
      this.lose();
    }
  }

  private lose(): void {
    this.dropped += 1;
    this.omitted += 1;
  }

  private limited(): boolean {
    const now = this.system.clock.mono();
    while (this.recent.length > 0 && now - (this.recent[0] as number) >= 60_000) this.recent.shift();
    return this.transport.perMinute > 0 && this.recent.length >= this.transport.perMinute;
  }

  /** Sends what waits, in order, until one fails or the limit of the minute is reached. It never throws. */
  async flush(changed: () => void): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length > 0 && this.system.clock.mono() >= this.nextAt && !this.limited()) {
        const notice = this.queue[0] as Notice;
        if (this.system.clock.mono() - notice.queuedAt >= EXPIRE_MS) {
          this.queue.shift();
          this.lose();
          continue;
        }
        const delivered = await this.deliver(notice);
        changed();
        if (!delivered) break;
      }
    } finally {
      this.sending = false;
    }
  }

  private async deliver(notice: Notice): Promise<boolean> {
    const omitted = this.omitted;
    const body = omitted > 0 ? { ...notice.body, omitted } : notice.body;
    if (this.transport.perMinute > 0) this.recent.push(this.system.clock.mono());
    const outcome = await this.transport.send(body, notice.pending).catch(() => ({ ok: false, status: 0, refused: false, took: 0 }));
    // The queue may have dropped it while it was being sent.
    if (outcome.ok || outcome.refused) {
      notice.pending.splice(0, outcome.took);
      if (notice.pending.length === 0 && this.queue[0] === notice) {
        this.queue.shift();
        if (outcome.ok) this.sent += 1;
      }
    }
    if (outcome.ok) {
      this.omitted -= omitted;
      this.attempts = 0;
      this.failingSince = null;
      this.failing = false;
      this.lastSentAt = this.system.clock.wall().toISOString();
      this.lastError = null;
      return true;
    }
    if (outcome.refused) this.dropped += 1;
    const now = this.system.clock.mono();
    this.lastError = outcome.status === 0 ? "no answer" : `status ${outcome.status}`;
    console.error(`notice not delivered by ${this.transport.id} (${this.lastError})`);
    this.failingSince ??= now;
    this.failing = now - this.failingSince >= FAILING_MS;
    this.nextAt = now + (RETRY_MS[Math.min(this.attempts, RETRY_MS.length - 1)] as number);
    this.attempts += 1;
    return false;
  }

  view(): ChannelView {
    return {
      id: this.transport.id, enabled: true, waiting: this.queue.length, sent: this.sent, dropped: this.dropped,
      failing: this.failing, last_sent_at: this.lastSentAt, last_error: this.lastError,
    };
  }
}

function transports(system: System, config: NoticeConfig, post: Post): Transport[] {
  const { syslog, email, telegram } = config;
  const unit = config.name ?? "SYNWAVE";
  const language = config.language ?? "en";
  const perMinute = config.perMinute ?? 10;
  const found: Transport[] = [];
  if (config.url !== "") {
    found.push({
      id: "webhook", minSeverity: config.minSeverity, perMinute: 0, recipients: () => [""],
      send: async (body) => ({ ...(await sendWebhook(post, config.url, config.key, body, system.clock.wall().toISOString())), took: 1 }),
    });
  }
  if (syslog !== undefined) {
    found.push({
      id: "syslog", minSeverity: "INFO", perMinute: 0, recipients: () => [""],
      send: async (body) => ({ ...(await sendSyslog(syslog, syslogMessage(body, unit))), took: 1 }),
    });
  }
  if (email !== undefined) {
    found.push({
      id: "email", minSeverity: config.minSeverity, perMinute,
      recipients: (escalated) => [...new Set([...email.to, ...(escalated ? email.escalateTo : [])])],
      send: async (body, pending) => {
        const { subject, text } = textOf(body, unit, language);
        return { ...(await sendMail(email, pending, subject, text, system.clock.wall())), took: pending.length };
      },
    });
  }
  if (telegram !== undefined) {
    found.push({
      id: "telegram", minSeverity: config.minSeverity, perMinute,
      recipients: (escalated) => [...new Set([...telegram.chats, ...(escalated ? telegram.escalateChats : [])])],
      send: async (body, pending) => ({ ...(await sendTelegram(post, telegram, pending[0] as string, textOf(body, unit, language).text)), took: 1 }),
    });
  }
  return found;
}

export class Notices {
  private readonly channels: Channel[];
  /** For each critical alarm nobody acknowledged: how often it was told again, and since when it is waiting. */
  private readonly waitingFor = new Map<string, { times: number; since: number }>();

  constructor(private readonly system: System, private readonly config: NoticeConfig, post: Post = fetch) {
    this.channels = transports(system, config, post).map((transport) => new Channel(system, transport));
    system.subscribe((event) => this.take(event));
    system.noticeHub = this;
  }

  get waiting(): number {
    return this.channels.reduce((total, channel) => total + channel.queue.length, 0);
  }

  get sent(): number {
    return this.channels.reduce((total, channel) => total + channel.sent, 0);
  }

  get dropped(): number {
    return this.channels.reduce((total, channel) => total + channel.dropped, 0);
  }

  view(): NoticesView {
    return {
      min_severity: this.config.minSeverity,
      escalate_minutes: (this.config.escalateMs ?? 0) / 60_000,
      channels: CHANNEL_IDS.map((id) => this.channels.find((channel) => channel.transport.id === id)?.view() ?? offChannel(id)),
    };
  }

  /** Queues a test notice; false: that channel is off. */
  test(id: ChannelId): boolean {
    const channel = this.channels.find((item) => item.transport.id === id);
    if (channel === undefined) return false;
    channel.add({ kind: "test", event_id: randomUUID(), severity: "INFO", at: this.system.clock.wall().toISOString(), simulated: true });
    return true;
  }

  private body(kind: Kind, eventId: string, alarm: Alarm, at: string): NoticeBody {
    return { kind, event_id: eventId, alarm_id: alarm.alarm_id, code: alarm.code, severity: alarm.severity, started_at: alarm.started_at, at, simulated: true };
  }

  private take(event: Event): void {
    if (event.event_type !== "FAULT_RAISED" && event.event_type !== "FAULT_CLEARED") return;
    const id = String(event.payload?.alarm_id);
    const alarm = this.system.alarms.get(id);
    if (alarm === undefined) return;
    const raised = event.event_type === "FAULT_RAISED";
    for (const channel of this.channels) {
      // The failure of a channel is not sent through that channel.
      if (alarm.code === "NOTIFY_CHANNEL_FAILED" && channel.broken) continue;
      if (raised ? SEVERITIES.indexOf(alarm.severity) < SEVERITIES.indexOf(channel.transport.minSeverity) : !channel.told.has(id)) continue;
      if (raised) channel.told.add(id);
      else channel.told.delete(id);
      channel.add(this.body(raised ? "raised" : "cleared", event.event_id, alarm, event.timestamp_utc));
    }
  }

  /** Tells again, to people and by the webhook, the critical alarms that nobody has acknowledged. */
  private escalate(): void {
    const after = this.config.escalateMs ?? 0;
    if (after <= 0) return;
    const now = this.system.clock.mono();
    for (const id of this.waitingFor.keys()) {
      const alarm = this.system.alarms.get(id);
      if (alarm === undefined || !alarm.active || alarm.acknowledged_by !== undefined) this.waitingFor.delete(id);
    }
    for (const alarm of this.system.alarms.values()) {
      if (!alarm.active || alarm.severity !== "CRITICAL" || alarm.acknowledged_by !== undefined) continue;
      const state = this.waitingFor.get(alarm.alarm_id) ?? { times: 0, since: now };
      this.waitingFor.set(alarm.alarm_id, state);
      if (state.times >= (this.config.escalateTimes ?? 3) || now - state.since < after) continue;
      state.times += 1;
      state.since = now;
      const body = this.body("escalated", randomUUID(), alarm, this.system.clock.wall().toISOString());
      // A log is not somebody to insist to.
      for (const channel of this.channels) if (channel.transport.id !== "syslog") channel.add(body);
    }
  }

  /** Sends what waits on every channel; a slow one does not hold the others. It never throws. */
  async flush(): Promise<void> {
    this.escalate();
    const changed = () => {
      this.system.noticesFailing = this.channels.some((channel) => channel.failing);
    };
    await Promise.all(this.channels.map((channel) => channel.flush(changed)));
  }
}

function offChannel(id: ChannelId): ChannelView {
  return { id, enabled: false, waiting: 0, sent: 0, dropped: 0, failing: false, last_sent_at: null, last_error: null };
}

/** What is shown when no channel is configured. */
export function noticesOff(config: NoticeConfig): NoticesView {
  return { min_severity: config.minSeverity, escalate_minutes: (config.escalateMs ?? 0) / 60_000, channels: CHANNEL_IDS.map(offChannel) };
}
