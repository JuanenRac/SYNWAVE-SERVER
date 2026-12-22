// =============================================================================
// SYNWAVE - src/recovery.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Recovery codes: what signs in when the authenticator application is lost.
// Each is 80 random bits and works once; only its digest is kept, which is
// enough for a value that nobody could guess.
import { createHash, randomBytes } from "node:crypto";
import { base32 } from "./totp.ts";

export const RECOVERY_CODES = 10;

/** New codes, as they are shown: four groups of four. */
export const newRecoveryCodes = (): string[] =>
  Array.from({ length: RECOVERY_CODES }, () => (base32(randomBytes(10)).match(/.{4}/g) as string[]).join("-"));

/** What a person typed, without spaces and hyphens and in capitals; null when it cannot be a recovery code. */
export function recoveryCode(given: unknown): string | null {
  if (typeof given !== "string" || given.length > 64) return null;
  const code = given.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z2-7]{16}$/.test(code) ? code : null;
}

/** The digest kept for a code; the name is part of it, so a digest is of no use for another user. */
export const recoveryDigest = (name: string, code: string): string =>
  createHash("sha256").update(`${name}:${code.replace(/-/g, "")}`).digest("hex");
