// =============================================================================
// SYNWAVE - src/hmi/audioLink.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Listening on the screen of the equipment: the audio of one point of /api/audio, made smaller (16 kHz, one channel,
// 16 bit: 32 kB each second) and passed over the USB link in pieces of 80 ms. The server decides whether it may be
// heard. The audio gives way to everything else: a piece that cannot go soon is dropped.

/** Three samples of two channels at 48 kHz make one of one channel at 16 kHz. */
export function shrink(piece: Buffer): { sound: Buffer; rest: Buffer } {
  const groups = Math.floor(piece.length / 12);
  const sound = Buffer.alloc(groups * 2);
  for (let group = 0; group < groups; group++) {
    let sum = 0;
    for (let at = 0; at < 6; at++) sum += piece.readInt16LE(group * 12 + at * 2);
    sound.writeInt16LE(Math.round(sum / 6), group * 2);
  }
  return { sound, rest: piece.subarray(groups * 12) };
}

export const PIECE_BYTES = 2560;

export class AudioLink {
  private stop: AbortController | null = null;

  constructor(private readonly options: {
    server: string;
    /** The bridge's own authorization; empty when it may not put it. */
    own: () => string;
    data: (id: number, payload: string) => void;
    ended: (id: number, payload: string) => void;
    fetcher?: typeof fetch;
  }) {}

  /** `{"source","point","authorization"?}`; an empty source only stops. */
  listen(id: number, document: Record<string, unknown>): void {
    this.close();
    const { source, point, authorization } = document;
    if (typeof source !== "string" || source === "") return;
    const end = (reason: string) => this.options.ended(id, JSON.stringify({ reason }));
    if (!/^[a-z]+:[0-9]{1,2}$/.test(source) || typeof point !== "string" || !/^[a-z_]{1,16}$/.test(point)) return end("bad_request");
    const own = typeof authorization === "string" && /^Bearer \S{1,512}$/.test(authorization) ? authorization : this.options.own();
    const stop = new AbortController();
    this.stop = stop;
    void this.relay(id, `/api/audio/listen?source=${source}&point=${point}`, own, stop.signal).then(
      (reason) => { if (!stop.signal.aborted) end(reason); },
      () => { if (!stop.signal.aborted) end("unavailable"); },
    );
  }

  private async relay(id: number, path: string, authorization: string, signal: AbortSignal): Promise<string> {
    const response = await (this.options.fetcher ?? fetch)(new URL(path, this.options.server), { headers: { authorization }, redirect: "error", signal });
    if (!response.ok || response.body === null) {
      const body = (await response.json().catch(() => null)) as { error?: { code?: string; details?: { reason?: string } } } | null;
      return String(body?.error?.details?.reason ?? body?.error?.code ?? "unavailable");
    }
    let rest: Buffer = Buffer.alloc(0);
    let waiting: Buffer = Buffer.alloc(0);
    for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (signal.aborted) break;
      const made = shrink(Buffer.concat([rest, piece]));
      rest = made.rest;
      waiting = Buffer.concat([waiting, made.sound]);
      while (waiting.length >= PIECE_BYTES) {
        this.options.data(id, JSON.stringify({ d: waiting.subarray(0, PIECE_BYTES).toString("base64") }));
        waiting = waiting.subarray(PIECE_BYTES);
      }
    }
    return "ended";
  }

  close(): void {
    this.stop?.abort();
    this.stop = null;
  }
}
