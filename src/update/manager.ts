// =============================================================================
// SYNWAVE - src/update/manager.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The side of the server: it receives or downloads a package, checks it, says
// what it would change and, when asked, leaves a request for the update agent.
// It never unpacks into the programs and never runs anything. With the
// simulator on, the installation is only played out in memory.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ApiError, type ApiErrorCode } from "../errors.ts";
import { VERSION } from "../status.ts";
import { readJson, writeWhole } from "./files.ts";
import { latestPackage } from "./github.ts";
import { versionOf } from "./installer.ts";
import { SystemPackages } from "./system.ts";
import { compareVersions, COMPONENTS, installable, isComponent, isPublicKey, PackageError, parseName, verifyPackage, type Component } from "./package.ts";

export interface UpdateConfig {
  upload: boolean;
  github: boolean;
  /** The packages of the operating system may be listed and upgraded. */
  system?: boolean;
  simulate: boolean;
  /** Folder for the request and the package; empty: nothing can be updated (unless simulated). */
  dir: string;
  stateDir: string;
  /** Where the programs are, to read the version of a part the agent has not installed yet; empty: not read. */
  prefix?: string;
  publicKey: string;
  maxBytes: number;
  /** Hours between searches for a newer release while the GitHub way is on; 0: only when asked. */
  checkHours: number;
}

export interface Plan {
  plan_id: string;
  component: Component;
  version: string;
  installed: string | null;
  change: "install" | "upgrade" | "downgrade" | "same";
  sha256: string;
  source: "upload" | "github";
}

const PLAN_MS = 15 * 60_000;
/** A second confirmation has to come soon after the first. */
const CONFIRM_MS = 2 * 60_000;
/** A scheduled time further away than this is refused, and one missed by more than the grace is dropped. */
const SCHEDULE_AHEAD_MS = 30 * 24 * 3_600_000;
const SCHEDULE_GRACE_MS = 3_600_000;

/** What the manager needs from the rest of the server. */
export interface UpdateHooks {
  /** True only when the mute is confirmed and the transmitter is disarmed; unknown is false. */
  quiet: () => boolean;
  /** Something a person should know: an update is waiting, or a scheduled one ran or could not run. */
  notice: (type: "UPDATE_AVAILABLE" | "UPDATE_SCHEDULED_RUN" | "UPDATE_SCHEDULED_DROPPED", payload: Record<string, unknown>) => void;
}

export interface Order {
  actor: string;
  /** The identifier answered to the first step; absent on the first step. */
  confirmation?: unknown;
}

interface Scheduled {
  component: Component;
  version: string;
  file: string;
  signature: string;
  downgrade: boolean;
  at: number;
  actor: string;
}

const REFUSALS: Record<string, ApiErrorCode> = {
  too_large: "PAYLOAD_TOO_LARGE",
  not_quiet: "INTERLOCK_OPEN",
  scheduled: "INVALID_STATE",
  nothing_scheduled: "INVALID_STATE",
  confirmation_expired: "INVALID_STATE",
  disabled: "INVALID_STATE",
  unavailable: "INVALID_STATE",
  plan_changed: "INVALID_STATE",
  already_installed: "INVALID_STATE",
  downgrade_unconfirmed: "INVALID_STATE",
  nothing_to_restore: "INVALID_STATE",
  no_key: "INVALID_STATE",
  not_installed: "INVALID_STATE",
  new_distribution: "INVALID_STATE",
  busy: "BUSY",
  github_unreachable: "BUSY",
};

export function updateError(reason: string): ApiError {
  return new ApiError(REFUSALS[reason] ?? "INVALID_SCHEMA", "The update was refused.", { reason });
}

export class UpdateManager {
  readonly config: UpdateConfig;
  private readonly transport: typeof fetch;
  private readonly now: () => number;
  private plan: (Plan & { file: string; signature: string; expires: number; archive?: Buffer }) | null = null;
  private working = false;
  private readonly simulated: Partial<Record<Component, { version: string; previous?: string }>> = {};
  private simulatedReport: Record<string, unknown> | null = null;
  private readonly hooks: UpdateHooks;
  private pending: { id: string; key: string; actor: string; expires: number } | null = null;
  private scheduled: Scheduled | null = null;
  private searchedAt: number | null = null;

  constructor(
    config: UpdateConfig, transport: typeof fetch = (...args) => fetch(...args), now: () => number = Date.now,
    hooks: UpdateHooks = { quiet: () => false, notice: () => undefined },
  ) {
    this.hooks = hooks;
    this.config = config;
    this.transport = transport;
    this.now = now;
    this.simulated.server = { version: VERSION };
    this.scheduled = this.saved();
  }

  /** A scheduled installation outlives a restart; a file that is not understood schedules nothing. */
  private saved(): Scheduled | null {
    if (this.config.simulate || this.config.dir === "") return null;
    const entry = readJson(join(this.config.dir, "schedule.json")) as Partial<Scheduled> | null;
    const whole = entry !== null && isComponent(entry.component) && typeof entry.at === "number" && typeof entry.downgrade === "boolean" &&
      [entry.version, entry.file, entry.signature, entry.actor].every((value) => typeof value === "string");
    return whole ? (entry as Scheduled) : null;
  }

  private schedule(entry: Scheduled | null): void {
    this.scheduled = entry;
    if (this.config.simulate || this.config.dir === "") return;
    const file = join(this.config.dir, "schedule.json");
    if (entry === null) rmSync(file, { force: true });
    else {
      mkdirSync(this.config.dir, { recursive: true, mode: 0o700 });
      writeWhole(file, JSON.stringify(entry), 0o600);
    }
  }

  private get available(): boolean {
    return this.config.simulate || this.config.dir !== "";
  }

  private installedVersion(component: Component): string | null {
    if (this.config.simulate) return this.simulated[component]?.version ?? null;
    if (component === "server") return VERSION;
    const entry = readJson(join(this.config.stateDir, "installed.json"))?.[component] as { version?: unknown } | undefined;
    if (typeof entry?.version === "string") return entry.version;
    return this.config.prefix ? versionOf(join(this.config.prefix, COMPONENTS[component].link)) : null;
  }

  private canRestore(component: Component): boolean {
    if (this.config.simulate) return this.simulated[component]?.previous !== undefined;
    const entry = readJson(join(this.config.stateDir, "installed.json"))?.[component] as { previous?: unknown } | undefined;
    return entry?.previous !== undefined;
  }

  private busy(): boolean {
    return this.working || (!this.config.simulate && this.config.dir !== "" && existsSync(join(this.config.dir, "request.json")));
  }

  view(): Record<string, unknown> {
    if (this.plan !== null && this.plan.expires <= this.now()) this.plan = null;
    const { file: _file, signature: _signature, expires: _expires, archive: _archive, ...plan } = this.plan ?? {};
    return {
      upload: this.config.upload && this.available,
      github: this.config.github && this.available,
      simulated: this.config.simulate,
      key_configured: isPublicKey(this.config.publicKey),
      max_bytes: this.config.maxBytes,
      busy: this.busy(),
      // Whether an installation could start now: it needs the transmitter muted and disarmed.
      quiet: this.hooks.quiet(),
      // After any installation or restore the transmitter stays muted until a person asks otherwise.
      stays_muted: true,
      scheduled: this.scheduled === null ? null : {
        component: this.scheduled.component, version: this.scheduled.version, at: new Date(this.scheduled.at).toISOString(), by: this.scheduled.actor,
      },
      searched_at: this.searchedAt === null ? null : new Date(this.searchedAt).toISOString(),
      components: (Object.keys(COMPONENTS) as Component[]).map((id) => ({ id, installed: this.installedVersion(id), can_restore: this.canRestore(id) })),
      plan: this.plan === null ? null : plan,
      report: this.config.simulate ? this.simulatedReport : this.config.stateDir === "" ? null : readJson(join(this.config.stateDir, "report.json")),
    };
  }

  private gate(on: boolean): void {
    if (!on) throw updateError("disabled");
    if (!this.available) throw updateError("unavailable");
    if (!isPublicKey(this.config.publicKey)) throw updateError("no_key");
    if (this.busy()) throw updateError("busy");
    // The package waiting for its time must not be replaced under it.
    if (this.scheduled !== null) throw updateError("scheduled");
  }

  /** Checked before the body of an upload is read. */
  gateUpload(): void {
    this.gate(this.config.upload);
  }

  private stage(source: Plan["source"], name: string, archive: Buffer, signature: string, keep = PLAN_MS): Record<string, unknown> {
    if (archive.length > this.config.maxBytes) throw updateError("too_large");
    let verified;
    try {
      verified = verifyPackage(name, archive, signature, this.config.publicKey);
    } catch (error) {
      throw error instanceof PackageError ? updateError(error.reason) : error;
    }
    const { component, version } = verified;
    const installed = this.installedVersion(component);
    if (!this.config.simulate && installed === null && !installable(component)) throw updateError("not_installed");
    const order = installed === null ? null : compareVersions(version, installed);
    if (!this.config.simulate) {
      const staged = join(this.config.dir, "staged");
      rmSync(staged, { recursive: true, force: true });
      mkdirSync(staged, { recursive: true, mode: 0o700 });
      writeWhole(join(staged, name), archive, 0o600);
    }
    this.plan = {
      plan_id: randomBytes(12).toString("hex"), component, version, installed,
      change: order === null ? "install" : order > 0 ? "upgrade" : order < 0 ? "downgrade" : "same",
      sha256: verified.sha256, source, file: name, signature, expires: this.now() + keep,
    };
    return this.view();
  }

  upload(name: string, archive: Buffer, signature: string): Record<string, unknown> {
    this.gate(this.config.upload);
    return this.stage("upload", name, archive, signature);
  }

  async check(component: unknown): Promise<Record<string, unknown>> {
    this.gate(this.config.github);
    if (!isComponent(component)) throw updateError("bad_request");
    this.working = true;
    try {
      const found = await latestPackage(this.transport, component, this.config.maxBytes);
      return this.stage("github", found.name, found.archive, found.signature);
    } catch (error) {
      throw error instanceof PackageError ? updateError(error.reason) : error;
    } finally {
      this.working = false;
    }
  }

  private request(document: Record<string, unknown>): void {
    mkdirSync(this.config.dir, { recursive: true, mode: 0o700 });
    writeWhole(join(this.config.dir, "request.json"), JSON.stringify(document), 0o600);
  }

  /**
   * The first step answers an identifier and does nothing; the second step repeats the same order with it. The identifier
   * is used once, by the same person, for the same order.
   */
  private confirm(key: string, order: Order): Record<string, unknown> | null {
    if (order.confirmation === undefined) {
      this.pending = { id: randomBytes(12).toString("hex"), key, actor: order.actor, expires: this.now() + CONFIRM_MS };
      return { ...this.view(), confirmation: { id: this.pending.id, expires_at: new Date(this.pending.expires).toISOString() } };
    }
    const pending = this.pending;
    if (pending === null || pending.id !== order.confirmation || pending.key !== key || pending.actor !== order.actor || pending.expires <= this.now()) {
      throw updateError("confirmation_expired");
    }
    this.pending = null;
    return null;
  }

  private whenOf(at: unknown): number | null {
    if (at === undefined || at === null) return null;
    const when = typeof at === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,3})?)?(Z|[+-][0-9]{2}:[0-9]{2})$/.test(at) ? Date.parse(at) : NaN;
    if (!Number.isFinite(when) || when <= this.now() || when - this.now() > SCHEDULE_AHEAD_MS) throw updateError("bad_request");
    return when;
  }

  private apply(component: Component, version: string, installed: string | null, file: string, signature: string, downgrade: boolean): void {
    if (this.config.simulate) {
      this.simulated[component] = { version, ...(installed === null ? {} : { previous: installed }) };
      this.played("install", component, version);
    } else {
      this.request({ action: "install", file, signature, downgrade });
    }
  }

  /** The plan on the screen of the person is the one installed; another upload changes its identifier. */
  install(planId: unknown, downgrade: boolean, order: Order, at?: unknown): Record<string, unknown> {
    this.gate(this.config.upload || this.config.github);
    const plan = this.plan;
    if (plan === null || plan.expires <= this.now() || plan.plan_id !== planId) throw updateError("plan_changed");
    if (plan.change === "same") throw updateError("already_installed");
    if (plan.change === "downgrade" && !downgrade) throw updateError("downgrade_unconfirmed");
    const when = this.whenOf(at);
    // A scheduled installation is checked again when its time comes.
    if (when === null && !this.hooks.quiet()) throw updateError("not_quiet");
    const first = this.confirm(`install ${plan.plan_id} ${downgrade} ${when ?? "now"}`, order);
    if (first !== null) return first;
    this.plan = null;
    if (when === null) this.apply(plan.component, plan.version, plan.installed, plan.file, plan.signature, downgrade);
    else {
      this.schedule({ component: plan.component, version: plan.version, file: plan.file, signature: plan.signature, downgrade, at: when, actor: order.actor });
    }
    return this.view();
  }

  /** Takes a scheduled installation back; one step, since nothing changes on the machine. */
  cancel(): Record<string, unknown> {
    if (this.scheduled === null) throw updateError("nothing_scheduled");
    this.schedule(null);
    return this.view();
  }

  rollback(component: unknown, order: Order): Record<string, unknown> {
    if (!(this.config.upload || this.config.github)) throw updateError("disabled");
    if (!this.available) throw updateError("unavailable");
    if (this.busy()) throw updateError("busy");
    if (this.scheduled !== null) throw updateError("scheduled");
    if (!isComponent(component) || !this.canRestore(component)) throw updateError("nothing_to_restore");
    if (!this.hooks.quiet()) throw updateError("not_quiet");
    const first = this.confirm(`rollback ${component}`, order);
    if (first !== null) return first;
    if (this.config.simulate) {
      const previous = this.simulated[component]?.previous as string;
      this.simulated[component] = { version: previous };
      this.played("rollback", component, previous);
    } else {
      this.request({ action: "rollback", component });
    }
    return this.view();
  }

  private readonly packages = SystemPackages.from(process.env);

  /** Lists what Debian would upgrade. Nothing changes but the lists of apt. */
  systemCheck(): Record<string, unknown> {
    this.gateSystem();
    this.packages.request({ action: "list" });
    return this.systemView();
  }

  /** Upgrades the packages of the list the person saw, in two steps; the transmitter has to be quiet. */
  systemApply(digest: unknown, order: Order): Record<string, unknown> {
    this.gateSystem();
    const report = this.packages.view(true).report;
    if (report === null || report.state !== "done" || report.packages.length === 0 || report.digest !== digest) throw updateError("plan_changed");
    if (report.blocked !== null) throw updateError("new_distribution");
    if (!this.hooks.quiet()) throw updateError("not_quiet");
    const first = this.confirm(`system ${report.digest}`, order);
    if (first !== null) return { ...this.systemView(), confirmation: first.confirmation };
    this.packages.request({ action: "upgrade", digest: report.digest });
    return this.systemView();
  }

  systemView(): Record<string, unknown> {
    return { ...this.packages.view(this.config.system === true), quiet: this.hooks.quiet() };
  }

  private gateSystem(): void {
    if (this.config.system !== true) throw updateError("disabled");
    const view = this.packages.view(true);
    if (!view.available) throw updateError("unavailable");
    if (view.pending || this.busy()) throw updateError("busy");
  }

  /** Called every so often by the server: runs a scheduled installation and searches for newer releases. */
  async tick(): Promise<void> {
    this.runScheduled();
    await this.search();
  }

  private runScheduled(): void {
    const entry = this.scheduled;
    if (entry === null || this.now() < entry.at) return;
    const payload = { component: entry.component, version: entry.version, by: entry.actor };
    const late = this.now() - entry.at > SCHEDULE_GRACE_MS;
    const on = (this.config.upload || this.config.github) && this.available;
    if (late || !on) {
      this.schedule(null);
      this.hooks.notice("UPDATE_SCHEDULED_DROPPED", { ...payload, reason: late ? "missed" : "disabled" });
      return;
    }
    // Waits, within the grace, for the transmitter to be quiet; it is never made quiet here.
    if (this.busy() || !this.hooks.quiet()) return;
    this.schedule(null);
    this.apply(entry.component, entry.version, this.installedVersion(entry.component), entry.file, entry.signature, entry.downgrade);
    this.hooks.notice("UPDATE_SCHEDULED_RUN", payload);
  }

  /** Looks for a newer release, checks it and leaves it waiting for an order. It installs nothing. */
  private async search(): Promise<void> {
    const every = this.config.checkHours * 3_600_000;
    if (every <= 0 || !this.config.github || !this.available || !isPublicKey(this.config.publicKey)) return;
    if (this.searchedAt !== null && this.now() - this.searchedAt < every) return;
    // A plan somebody is looking at, or waiting for its time, is left alone.
    if (this.busy() || this.scheduled !== null || (this.plan !== null && this.plan.expires > this.now())) return;
    this.searchedAt = this.now();
    this.working = true;
    try {
      for (const component of Object.keys(COMPONENTS) as Component[]) {
        const installed = this.installedVersion(component);
        if (installed === null) continue;
        try {
          const found = await latestPackage(this.transport, component, this.config.maxBytes);
          if (compareVersions(parseName(found.name).version, installed) <= 0) continue;
          this.stage("github", found.name, found.archive, found.signature, every);
          this.hooks.notice("UPDATE_AVAILABLE", { component, version: parseName(found.name).version });
          return;
        } catch (error) {
          // No release, no network or a package that does not pass: said in the log, tried again at the next search.
          console.warn(`update search for ${component}:`, error instanceof PackageError ? error.reason : (error as Error).message);
        }
      }
    } finally {
      this.working = false;
    }
  }

  private played(action: string, component: Component, version: string): void {
    this.simulatedReport = { state: "done", action, component, version, finished_at: new Date(this.now()).toISOString() };
  }
}
