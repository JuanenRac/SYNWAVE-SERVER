// =============================================================================
// SYNWAVE - src/update/installer.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The work of the update agent, which runs apart from the server with the right
// to change the programs. It trusts nothing the server wrote: it copies the
// package into its own folder, checks the signature with its own key, puts the
// new version beside the old one, switches a link, asks the service whether it
// is well and, when it is not, puts the old one back.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { readJson, readPlain, writeWhole } from "./files.ts";
import { compareVersions, COMPONENTS, extract, installable, isComponent, PackageError, parseName, verifyPackage, type Component } from "./package.ts";

export interface AgentOptions {
  /** Off, every request is refused. */
  enabled: boolean;
  allowDowngrade: boolean;
  publicKey: string;
  maxBytes: number;
  /** Folder the server writes its request and the package in. */
  spool: string;
  /** Folder of the agent alone, which the server only reads. */
  state: string;
  /** Where the programs are: <prefix>/<link of each component> is a link into <prefix>/releases. */
  prefix: string;
}

export interface AgentSystem {
  /** Installs the dependencies the lock file of the folder names. */
  installDependencies(folder: string): Promise<void>;
  restart(component: Component): Promise<void>;
  /** True when the component answers as the given version. */
  healthy(component: Component, version: string): Promise<boolean>;
}

export interface Report {
  state: "done" | "failed" | "rolled_back";
  action: "install" | "rollback";
  component: Component | null;
  version: string | null;
  error?: string;
  finished_at: string;
}

/** The version a folder of programs states: its VERSION file, else its package.json. */
export function versionOf(folder: string): string | null {
  try {
    const stated = readPlain(join(folder, "VERSION"), 64).toString("utf8").trim();
    if (/^(?:[0-9]{1,6}\.){2,3}[0-9]{1,6}$/.test(stated)) return stated;
  } catch {
    // No VERSION file: the server states it in package.json.
  }
  const version = readJson(join(folder, "package.json"))?.version;
  return typeof version === "string" ? version : null;
}

interface Installed {
  version: string;
  folder: string;
  previous?: { version: string; folder: string };
}

export class Installer {
  private readonly options: AgentOptions;
  private readonly system: AgentSystem;

  constructor(options: AgentOptions, system: AgentSystem) {
    this.options = options;
    this.system = system;
    mkdirSync(options.state, { recursive: true });
  }

  private installed(): Partial<Record<Component, Installed>> {
    return (readJson(join(this.options.state, "installed.json")) ?? {}) as Partial<Record<Component, Installed>>;
  }

  private remember(component: Component, entry: Installed): void {
    writeWhole(join(this.options.state, "installed.json"), JSON.stringify({ ...this.installed(), [component]: entry }));
  }

  private report(report: Omit<Report, "finished_at">): Report {
    const whole = { ...report, finished_at: new Date().toISOString() };
    writeWhole(join(this.options.state, "report.json"), JSON.stringify(whole));
    return whole;
  }

  private link(component: Component): string {
    return join(this.options.prefix, COMPONENTS[component].link);
  }

  private release(folder: string): string {
    return join(this.options.prefix, "releases", folder);
  }

  private point(component: Component, folder: string): void {
    const link = this.link(component);
    const next = `${link}.next`;
    rmSync(next, { force: true, recursive: false });
    symlinkSync(resolve(this.release(folder)), next, process.platform === "win32" ? "junction" : "dir");
    try {
      renameSync(next, link);
    } catch {
      // Only where a rename cannot replace a link.
      rmSync(link, { force: true, recursive: false });
      renameSync(next, link);
    }
  }

  /** What is in place now. A folder put there by hand is moved into releases, so that there is something to go back to. */
  private current(component: Component): { version: string; folder: string } | null {
    const link = this.link(component);
    let stat;
    try {
      stat = lstatSync(link);
    } catch {
      return null;
    }
    const known = this.installed()[component];
    if (stat.isSymbolicLink()) {
      const folder = basename(readlinkSync(link).replace(/[\\/]+$/, ""));
      return { folder, version: known?.folder === folder ? known.version : this.versionIn(this.release(folder)) };
    }
    const folder = `${component}-initial`;
    const version = this.versionIn(link);
    mkdirSync(join(this.options.prefix, "releases"), { recursive: true });
    renameSync(link, this.release(folder));
    this.point(component, folder);
    return { folder, version };
  }

  private versionIn(folder: string): string {
    return versionOf(folder) ?? "0.0.0";
  }

  /** A run that was cut leaves a journal: the version it started from is put back. */
  async recover(): Promise<boolean> {
    const journal = join(this.options.state, "journal.json");
    const entry = readJson(journal) as { component?: unknown; folder?: unknown; version?: unknown; action?: unknown } | null;
    if (entry === null || !isComponent(entry.component) || typeof entry.folder !== "string" || typeof entry.version !== "string") return false;
    this.point(entry.component, basename(entry.folder));
    this.remember(entry.component, { version: entry.version, folder: basename(entry.folder) });
    await this.system.restart(entry.component);
    rmSync(journal, { force: true });
    this.report({ state: "rolled_back", action: entry.action === "rollback" ? "rollback" : "install", component: entry.component, version: entry.version, error: "interrupted" });
    return true;
  }

  /** Takes the waiting request, if there is one. The request is removed first, so it is never run twice. */
  async run(): Promise<Report | null> {
    await this.recover();
    const file = join(this.options.spool, "request.json");
    if (!existsSync(file)) return null;
    const request = readJson(file);
    rmSync(file, { force: true });
    const action = request?.action === "rollback" ? "rollback" : "install";
    let component: Component | null = null;
    let version: string | null = null;
    try {
      if (!this.options.enabled) throw new PackageError("agent_disabled");
      if (request === null) throw new PackageError("bad_request");
      if (action === "rollback") {
        if (!isComponent(request.component)) throw new PackageError("bad_request");
        component = request.component;
        return this.report(await this.rollback(component));
      }
      ({ component, version } = parseName(request.file));
      return this.report(await this.install(String(request.file), String(request.signature ?? ""), request.downgrade === true));
    } catch (error) {
      if (!(error instanceof PackageError)) console.error(error);
      return this.report({ state: "failed", action, component, version, error: error instanceof PackageError ? error.reason : "install_failed" });
    }
  }

  private async install(name: string, signature: string, downgrade: boolean): Promise<Omit<Report, "finished_at">> {
    const staged = join(this.options.spool, "staged", parseName(name) && name);
    let archive: Buffer;
    try {
      archive = readPlain(staged, this.options.maxBytes);
    } catch {
      throw new PackageError("no_package");
    }
    // The bytes checked here are the bytes unpacked: the file of the server is not read again.
    const verified = verifyPackage(name, archive, signature, this.options.publicKey);
    rmSync(staged, { force: true });
    const { component, version } = verified;
    const before = this.current(component);
    // Their units and dependencies come with the installation of the machine, never with a package.
    if (before === null && !installable(component)) throw new PackageError("not_installed");
    if (before !== null) {
      const order = compareVersions(version, before.version);
      if (order === 0) throw new PackageError("already_installed");
      if (order < 0 && !(downgrade && this.options.allowDowngrade)) throw new PackageError("downgrade_refused");
    }
    const folder = `${component}-${version}`;
    const target = this.release(folder);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    try {
      extract(verified.files, target, COMPONENTS[component].executables);
      if (component === "server") await this.dependencies(target, before === null ? null : this.release(before.folder));
    } catch (error) {
      rmSync(target, { recursive: true, force: true });
      throw error;
    }
    const well = await this.switchTo("install", component, { version, folder }, before);
    if (!well) {
      rmSync(target, { recursive: true, force: true });
      return { state: before === null ? "failed" : "rolled_back", action: "install", component, version, error: "not_healthy" };
    }
    this.prune(component, before === null ? [folder] : [folder, before.folder]);
    return { state: "done", action: "install", component, version };
  }

  private async dependencies(target: string, previous: string | null): Promise<void> {
    const lock = (folder: string) => {
      try {
        return readFileSync(join(folder, "package-lock.json"), "utf8");
      } catch {
        return null;
      }
    };
    // Same lock file: the installed modules are copied and no network is needed.
    if (previous !== null && lock(previous) !== null && lock(previous) === lock(target) && existsSync(join(previous, "node_modules"))) {
      cpSync(join(previous, "node_modules"), join(target, "node_modules"), { recursive: true, verbatimSymlinks: true });
      return;
    }
    await this.system.installDependencies(target);
  }

  private async switchTo(
    action: "install" | "rollback", component: Component, next: { version: string; folder: string }, before: { version: string; folder: string } | null,
  ): Promise<boolean> {
    const journal = join(this.options.state, "journal.json");
    if (before !== null) writeWhole(journal, JSON.stringify({ action, component, ...before }));
    let well = false;
    try {
      this.point(component, next.folder);
      await this.system.restart(component);
      well = await this.system.healthy(component, next.version);
    } catch (error) {
      console.error(error);
    }
    if (well) {
      this.remember(component, { ...next, ...(before === null ? {} : { previous: before }) });
    } else if (before === null) {
      rmSync(this.link(component), { force: true, recursive: false });
    } else {
      this.point(component, before.folder);
      try {
        await this.system.restart(component);
      } catch (error) {
        console.error(error);
      }
    }
    rmSync(journal, { force: true });
    return well;
  }

  private async rollback(component: Component): Promise<Omit<Report, "finished_at">> {
    const entry = this.installed()[component];
    const previous = entry?.previous;
    if (entry === undefined || previous === undefined || !existsSync(this.release(basename(previous.folder)))) {
      throw new PackageError("nothing_to_restore");
    }
    const well = await this.switchTo("rollback", component, previous, { version: entry.version, folder: entry.folder });
    return { state: well ? "done" : "rolled_back", action: "rollback", component, version: previous.version, ...(well ? {} : { error: "not_healthy" }) };
  }

  /** Only the version in place and the one before it are kept. */
  private prune(component: Component, keep: string[]): void {
    for (const name of readdirSync(join(this.options.prefix, "releases"))) {
      if (name.startsWith(`${component}-`) && !keep.includes(name)) rmSync(this.release(name), { recursive: true, force: true });
    }
  }
}
