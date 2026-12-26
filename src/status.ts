// =============================================================================
// SYNWAVE - src/status.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
export const VERSION = "0.1.7";

/** What the server says about itself. There is no transmit path, so it is always inhibited. */
export function status() {
  return { service: "SYNWAVE-SERVER", version: VERSION, status: "ok", transmit: "inhibited" };
}
