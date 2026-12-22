// =============================================================================
// SYNWAVE - src/logbook.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The last lines the server wrote to its console, kept in memory so that they
// can be read and downloaded without access to the machine. Secrets are removed
// as each line is taken in.
import { format } from "node:util";

export const LINES_KEPT = 500;
const LINE_MAX = 2000;

export type LogLevel = "info" | "warning" | "error";

export interface LogLine {
  timestamp_utc: string;
  level: LogLevel;
  message: string;
}

const SECRETS: [RegExp, string][] = [
  [/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1[removed]@"],
  [/\b(Bearer)\s+\S+/gi, "$1 [removed]"],
  [/\b(password|passphrase|secret|token|code)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1$2[removed]"],
  // Session tokens, and long runs that may be a token, a key or a digest.
  [/\bs\.[A-Za-z0-9_-]{16,}/g, "[removed]"],
  [/\b[A-Za-z0-9_-]{40,}\b/g, "[removed]"],
];

export function redact(text: string): string {
  return SECRETS.reduce((line, [pattern, replacement]) => line.replace(pattern, replacement), text);
}

type Sink = Pick<Console, "log" | "info" | "warn" | "error">;

export class LogBook {
  private readonly lines: LogLine[] = [];
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  add(level: LogLevel, message: string): void {
    this.lines.push({ timestamp_utc: this.now().toISOString(), level, message: redact(message).slice(0, LINE_MAX) });
    if (this.lines.length > LINES_KEPT) this.lines.shift();
  }

  entries(): LogLine[] {
    return [...this.lines];
  }

  /** Keeps a copy of everything written to this console; it is still written as before. Returns how to stop. */
  capture(sink: Sink): () => void {
    const levels = { log: "info", info: "info", warn: "warning", error: "error" } as const;
    const originals = Object.keys(levels).map((name) => [name as keyof Sink, sink[name as keyof Sink]] as const);
    for (const [name, original] of originals) {
      sink[name] = (...args: unknown[]) => {
        this.add(levels[name], format(...args));
        original.apply(sink, args);
      };
    }
    return () => {
      for (const [name, original] of originals) sink[name] = original;
    };
  }
}
