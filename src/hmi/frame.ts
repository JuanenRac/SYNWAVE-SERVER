// =============================================================================
// SYNWAVE - src/hmi/frame.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Frames of the USB link with the screen of the equipment (docs/USB_PROTOCOL.md of SYNWAVE-HMI): version, type,
// sequence, command identifier, JSON payload and CRC-32C, COBS encoded and closed by a 00 byte.

export const PROTOCOL_VERSION = 1;
export const MAX_PAYLOAD = 4096;
const HEADER = 8;
const CRC = 4;
const MAX_RAW = HEADER + MAX_PAYLOAD + CRC;
const MAX_ENCODED = MAX_RAW + Math.floor(MAX_RAW / 254) + 1;

/** 1 to 12 are those of the screen; 32 onwards are offered by this computer and unknown to an older screen. */
export const TYPE = {
  HELLO: 1, HELLO_ACK: 2, PING: 3, PONG: 4, STATE: 5, COMMAND: 6, COMMAND_RESULT: 7, VIEW: 8, PAGE_REQ: 9, PAGE: 10,
  CONFIG: 11, LED_STATE: 12, API_REQUEST: 32, API_RESPONSE: 33, SUBSCRIBE: 34, LIVE: 35,
  PROC_VIEW: 41, PROC: 42, PROC_ORDER: 43, PROC_RESULT: 44,
  PHONE_ASK: 36, PHONE_STATE: 37, PHONE_OPEN: 38, PHONE_DATA: 39, PHONE_CLOSE: 40,
} as const;

export interface Frame {
  version: number;
  type: number;
  sequence: number;
  commandId: number;
  payload: string;
}

const TABLE = Uint32Array.from({ length: 256 }, (_item, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0x82f63b78 : 0);
  return crc >>> 0;
});

export function crc32c(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ TABLE[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

export function cobsEncode(data: Uint8Array): Buffer {
  const out = Buffer.alloc(data.length + Math.floor(data.length / 254) + 2);
  let codeAt = 0;
  let at = 1;
  let code = 1;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i]!;
    if (byte !== 0) {
      out[at++] = byte;
      code++;
    }
    if (byte === 0 || code === 0xff) {
      out[codeAt] = code;
      code = 1;
      codeAt = at;
      // a full block at the very end needs no new block
      if (byte !== 0 && i + 1 === data.length) return out.subarray(0, at);
      at++;
    }
  }
  out[codeAt] = code;
  return out.subarray(0, at);
}

export function cobsDecode(data: Uint8Array): Buffer | null {
  const out: number[] = [];
  for (let i = 0; i < data.length;) {
    const code = data[i]!;
    if (code === 0 || i + code > data.length) return null;
    for (let j = 1; j < code; j++) {
      if (data[i + j] === 0) return null;
      out.push(data[i + j]!);
    }
    i += code;
    if (code !== 0xff && i < data.length) out.push(0);
  }
  return Buffer.from(out);
}

/** The bytes for the wire with the closing 00; null when the payload is too long. */
export function encodeFrame(frame: Frame): Buffer | null {
  const payload = Buffer.from(frame.payload, "utf8");
  if (payload.length > MAX_PAYLOAD) return null;
  const raw = Buffer.alloc(HEADER + payload.length + CRC);
  raw.writeUInt8(frame.version, 0);
  raw.writeUInt8(frame.type, 1);
  raw.writeUInt16LE(frame.sequence & 0xffff, 2);
  raw.writeUInt32LE(frame.commandId >>> 0, 4);
  payload.copy(raw, HEADER);
  raw.writeUInt32LE(crc32c(raw.subarray(0, HEADER + payload.length)), HEADER + payload.length);
  return Buffer.concat([cobsEncode(raw), Buffer.from([0])]);
}

function decode(encoded: Uint8Array): Frame | null {
  const raw = cobsDecode(encoded);
  if (raw === null || raw.length < HEADER + CRC || raw.length > MAX_RAW) return null;
  const body = raw.length - CRC;
  if (crc32c(raw.subarray(0, body)) !== raw.readUInt32LE(body)) return null;
  return {
    version: raw.readUInt8(0), type: raw.readUInt8(1), sequence: raw.readUInt16LE(2), commandId: raw.readUInt32LE(4),
    payload: raw.toString("utf8", HEADER, body),
  };
}

/** Rebuilds frames from a byte stream. Cut frames, noise and boot messages are counted and dropped. */
export class FrameReader {
  private parts: number[] = [];
  private overflow = false;
  dropped = 0;

  feed(bytes: Uint8Array): Frame[] {
    const frames: Frame[] = [];
    for (const byte of bytes) {
      if (byte !== 0) {
        if (this.parts.length < MAX_ENCODED) this.parts.push(byte);
        else this.overflow = true;
        continue;
      }
      if (this.parts.length > 0) {
        const frame = this.overflow ? null : decode(Uint8Array.from(this.parts));
        if (frame === null) this.dropped++;
        else frames.push(frame);
      }
      this.reset();
    }
    return frames;
  }

  reset(): void {
    this.parts = [];
    this.overflow = false;
  }
}

/**
 * Cuts a text into pieces whose JSON form stays within `most` bytes, so that each fits in one frame with its wrapper.
 * A pair of UTF-16 halves is never cut.
 */
export function pieces(text: string, most = 3800): string[] {
  const out: string[] = [];
  for (let at = 0; at < text.length;) {
    let length = Math.min(most, text.length - at);
    for (;;) {
      const last = text.charCodeAt(at + length - 1);
      if (length > 1 && last >= 0xd800 && last <= 0xdbff) length--;
      const size = Buffer.byteLength(JSON.stringify(text.slice(at, at + length)));
      if (size <= most || length <= 2) break;
      length = Math.max(2, Math.floor((length * most) / size) - 1);
    }
    out.push(text.slice(at, at + length));
    at += length;
  }
  return out.length === 0 ? [""] : out;
}
