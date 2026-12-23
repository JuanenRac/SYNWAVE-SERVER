// =============================================================================
// SYNWAVE - src/notices.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Tells another system that an alarm was raised or closed, by a signed webhook.
// Off unless an address is set. It only sends: nothing is read from the answer
// but its status, and no order can arrive this way. The queue is in memory.
import { createHmac } from "node:crypto";
import type { Severity } from "./contract.ts";
import type { Event, System } from "./system.ts";

export interface NoticeConfig {
  /** Empty: no notice is sent. */
  url: string;
  /** Signs the body (HMAC-SHA-256). */
  key: string;
  minSeverity: Severity;
}

export const SEVERITIES: Severity[] = ["INFO", "WARNING", "ERROR", "CRITICAL"];
export const QUEUE_MAX = 100;
/** Waits between attempts; after the last one, every hour. */
export const RETRY_MS = [10_000, 30_000, 60_000, 300_000, 900_000, 3_600_000];
/** A notice not delivered in this time is dropped. */
export const EXPIRE_MS = 7 * 24 * 3_600_000;
/** After failing this long, the alarm NOTIFY_CHANNEL_FAILED is raised. */
export const FAILING_MS = 3_600_000;
const TIMEOUT_MS = 10_000;

export type Post = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string; redirect: "error"; signal: AbortSignal }) => Promise<{ status: number }>;

interface Notice {
  body: Record<string, unknown>;
  severity: Severity;
  queuedAt: number;
}

export class Notices {
  private readonly queue: Notice[] = [];
  /** Alarms whose start was told: only those have their end told. */
  private readonly told = new Set<string>();
  private attempts = 0;
  private nextAt = 0;
  private failingSince: number | null = null;
  private sending = false;
  sent = 0;
  dropped = 0;

  constructor(private readonly system: System, private readonly config: NoticeConfig, private readonly post: Post = fetch) {
    system.subscribe((event) => this.take(event));
  }

  get waiting(): number {
    return this.queue.length;
  }

  private take(event: Event): void {
    if (event.event_type !== "FAULT_RAISED" && event.event_type !== "FAULT_CLEARED") return;
    const id = String(event.payload?.alarm_id);
    const alarm = this.system.alarms.get(id);
    // The failure of this channel is not sent through this channel.
    if (alarm === undefined || alarm.code === "NOTIFY_CHANNEL_FAILED") return;
    const raised = event.event_type === "FAULT_RAISED";
    if (raised ? SEVERITIES.indexOf(alarm.severity) < SEVERITIES.indexOf(this.config.minSeverity) : !this.told.has(id)) return;
    if (raised) this.told.add(id);
    else this.told.delete(id);
    this.queue.push({
      body: {
        kind: raised ? "raised" : "cleared", event_id: event.event_id, alarm_id: id, code: alarm.code, severity: alarm.severity,
        started_at: alarm.started_at, at: event.timestamp_utc,
      },
      severity: alarm.severity,
      queuedAt: this.system.clock.mono(),
    });
    if (this.queue.length > QUEUE_MAX) {
      // Full: the oldest of the least severe goes first, and it is counted.
      const least = Math.min(...this.queue.map((notice) => SEVERITIES.indexOf(notice.severity)));
      this.queue.splice(this.queue.findIndex((notice) => SEVERITIES.indexOf(notice.severity) === least), 1);
      this.dropped += 1;
    }
  }

  /** Sends what waits, in order, until one fails. It never throws. */
  async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length > 0 && this.system.clock.mono() >= this.nextAt) {
        const notice = this.queue[0] as Notice;
        if (this.system.clock.mono() - notice.queuedAt >= EXPIRE_MS) {
          this.queue.shift();
          this.dropped += 1;
          continue;
        }
        if (!(await this.deliver(notice))) break;
      }
    } finally {
      this.sending = false;
    }
  }

  private async deliver(notice: Notice): Promise<boolean> {
    const body = JSON.stringify({ ...notice.body, sent_at: this.system.clock.wall().toISOString() });
    let status = 0;
    try {
      status = (await this.post(this.config.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Synwave-Signature": `sha256=${createHmac("sha256", this.config.key).update(body).digest("hex")}` },
        body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
      })).status;
    } catch {
      // The reason is not logged: it may carry the address, and the address may carry a secret.
    }
    const delivered = status >= 200 && status < 300;
    // An answer that says this notice will never be taken: retrying it would only hold the others back.
    const refused = !delivered && status >= 400 && status < 500 && status !== 408 && status !== 429;
    // The queue may have dropped it while it was being sent.
    if ((delivered || refused) && this.queue[0] === notice) this.queue.shift();
    if (delivered) {
      this.sent += 1;
      this.attempts = 0;
      this.failingSince = null;
      this.system.noticesFailing = false;
      return true;
    }
    if (refused) this.dropped += 1;
    const now = this.system.clock.mono();
    console.error(`notice not delivered (${status === 0 ? "no answer" : `status ${status}`})`);
    this.failingSince ??= now;
    this.system.noticesFailing = now - this.failingSince >= FAILING_MS;
    this.nextAt = now + (RETRY_MS[Math.min(this.attempts, RETRY_MS.length - 1)] as number);
    this.attempts += 1;
    return false;
  }
}
