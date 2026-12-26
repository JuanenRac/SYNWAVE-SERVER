// =============================================================================
// SYNWAVE - src/privacy.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// What a user who may only read is not shown: the addresses the EDI is sent to
// and the addresses audio is taken from. Everything else of a reading stays.
import type { DabChain } from "./dabChain.ts";
import type { Action } from "./shared.ts";
import { permissionsOf, type Identity, type Security } from "./security.ts";

/** Any one of these makes a user somebody who works on the equipment, and not only a reader. */
const WORKING: readonly Action[] = ["acknowledge", "configure", "clear_fault", "simulate", "programme", "administer", "arm", "transmit", "level_ceiling"];

export function seesAddresses(security: Security, identity: Identity): boolean {
  const permissions = permissionsOf(security, identity);
  return WORKING.some((action) => permissions[action].includes(identity.role));
}

/** DAB telemetry without the destination of the EDI. */
export function hideDestinations(channels: Record<string, unknown>[]): Record<string, unknown>[] {
  return channels.map((channel) => (typeof channel.edi === "object" && channel.edi !== null ? { ...channel, edi: { ...channel.edi, destination: null } } : channel));
}

/** The reading of the chain service without any address. */
export function hideChainAddresses(chain: DabChain): DabChain {
  const network = chain.network === null ? null : {
    ...chain.network,
    inputs: chain.network.inputs.map((input) => ({ ...input, address: "" })),
    destinations: chain.network.destinations.map((destination) => ({ ...destination, address: "" })),
  };
  return { ...chain, network, ...(chain.audio_settings === undefined ? {} : { audio_settings: chain.audio_settings.map((item) => ({
    ...item, input: null, ...(item.input_backup === undefined ? {} : { input_backup: null }),
    ...(item.packets === undefined ? {} : { packets: item.packets.map((entry) => ({ ...entry, input: null })) }),
  })) }) };
}

/** Values of the settings catalog without the EDI destinations. */
export function hideSettingAddresses<T extends Record<string, unknown>>(values: T): T {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, /^dab\.[0-9]+\.edi_destination$/.test(name) ? "" : value])) as T;
}

/** The report of the station service without the addresses its EDI is sent to. */
export function hideStationDestinations(report: unknown): unknown {
  if (typeof report !== "object" || report === null || Array.isArray(report)) return report;
  const shown: Record<string, unknown> = { ...report as Record<string, unknown> };
  const network = shown.network as { destinations?: unknown } | undefined;
  if (typeof network === "object" && network !== null && Array.isArray(network.destinations)) {
    shown.network = { ...network, destinations: network.destinations.map((item) => ({ ...item as object, address: "" })) };
  }
  if (typeof shown.outputs === "object" && shown.outputs !== null && "edi_udp" in shown.outputs) {
    shown.outputs = { ...shown.outputs, edi_udp: "" };
  }
  return shown;
}
