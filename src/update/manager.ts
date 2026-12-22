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
import { compareVersions, COMPONENTS, isComponent, isPublicKey, PackageError, verifyPackage, type Component } from "./package.ts";

export interface UpdateConfig {
  upload: boolean;
  github: boolean;
  simulate: boolean;
  /** Folder for the request and the package; empty: nothing can be updated (unless simulated). */
  dir: string;
  stateDir: string;
  publicKey: string;
  maxBytes: number;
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

const REFUSALS: Record<string, ApiErrorCode> = {
  too_large: "PAYLOAD_TOO_LARGE",
  disabled: "INVALID_STATE",
  unavailable: "INVALID_STATE",
  plan_changed: "INVALID_STATE",
  already_installed: "INVALID_STATE",
  downgrade_unconfirmed: "INVALID_STATE",
  nothing_to_restore: "INVALID_STATE",
  no_key: "INVALID_STATE",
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

  constructor(config: UpdateConfig, transport: typeof fetch = (...args) => fetch(...args), now: () => number = Date.now) {
    this.config = config;
    this.transport = transport;
    this.now = now;
    this.simulated.server = { version: VERSION };
  }

  private get available(): boolean {
    return this.config.simulate || this.config.dir !== "";
  }

  private installedVersion(component: Component): string | null {
    if (this.config.simulate) return this.simulated[component]?.version ?? null;
    if (component === "server") return VERSION;
    const entry = readJson(join(this.config.stateDir, "installed.json"))?.[component] as { version?: unknown } | undefined;
    return typeof entry?.version === "string" ? entry.version : null;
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
  }

  /** Checked before the body of an upload is read. */
  gateUpload(): void {
    this.gate(this.config.upload);
  }

  private stage(source: Plan["source"], name: string, archive: Buffer, signature: string): Record<string, unknown> {
    if (archive.length > this.config.maxBytes) throw updateError("too_large");
    let verified;
    try {
      verified = verifyPackage(name, archive, signature, this.config.publicKey);
    } catch (error) {
      throw error instanceof PackageError ? updateError(error.reason) : error;
    }
    const { component, version } = verified;
    const installed = this.installedVersion(component);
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
      sha256: verified.sha256, source, file: name, signature, expires: this.now() + PLAN_MS,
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

  /** The plan on the screen of the person is the one installed; another upload changes its identifier. */
  install(planId: unknown, downgrade: boolean): Record<string, unknown> {
    this.gate(this.config.upload || this.config.github);
    const plan = this.plan;
    if (plan === null || plan.expires <= this.now() || plan.plan_id !== planId) throw updateError("plan_changed");
    if (plan.change === "same") throw updateError("already_installed");
    if (plan.change === "downgrade" && !downgrade) throw updateError("downgrade_unconfirmed");
    this.plan = null;
    if (this.config.simulate) {
      this.simulated[plan.component] = { version: plan.version, ...(plan.installed === null ? {} : { previous: plan.installed }) };
      this.played("install", plan.component, plan.version);
    } else {
      this.request({ action: "install", file: plan.file, signature: plan.signature, downgrade });
    }
    return this.view();
  }

  rollback(component: unknown): Record<string, unknown> {
    if (!(this.config.upload || this.config.github)) throw updateError("disabled");
    if (!this.available) throw updateError("unavailable");
    if (this.busy()) throw updateError("busy");
    if (!isComponent(component) || !this.canRestore(component)) throw updateError("nothing_to_restore");
    if (this.config.simulate) {
      const previous = this.simulated[component]?.previous as string;
      this.simulated[component] = { version: previous };
      this.played("rollback", component, previous);
    } else {
      this.request({ action: "rollback", component });
    }
    return this.view();
  }

  private played(action: string, component: Component, version: string): void {
    this.simulatedReport = { state: "done", action, component, version, finished_at: new Date(this.now()).toISOString() };
  }
}
