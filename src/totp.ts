// =============================================================================
// SYNWAVE - src/totp.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// One-time codes by time (RFC 6238 with SHA-1, 6 digits, 30 s), the ones the
// usual authenticator applications give.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const STEP_MS = 30_000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of data) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export const newSecret = (): Buffer => randomBytes(20);

export function code(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = (mac[mac.length - 1] as number) & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The step a code belongs to, one step either side of now and later than the last one used; null when it is not good. */
export function matching(secret: Buffer, given: string, nowMs: number, lastStep: number): number | null {
  if (!/^[0-9]{6}$/.test(given)) return null;
  const now = Math.floor(nowMs / STEP_MS);
  for (const step of [now - 1, now, now + 1]) {
    if (step > lastStep && step >= 0 && timingSafeEqual(Buffer.from(code(secret, step)), Buffer.from(given))) return step;
  }
  return null;
}
