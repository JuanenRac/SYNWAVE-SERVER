// =============================================================================
// SYNWAVE - src/outputs.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Every FM and DAB output at once (GET /api/v1/outputs): whether each one is
// switched on and what is known of it. It only reads. An output is switched with
// its setting fm.N.enabled or dab.N.enabled; nothing is transmitted.
import { MULTIPLEXES, readDabChain, type DabChain } from "./dabChain.ts";
import type { System } from "./system.ts";

export const FM_OUTPUTS = 8;
export const DAB_OUTPUTS = MULTIPLEXES;

type Snapshot = Record<string, any>;
const numbers = (count: number) => Array.from({ length: count }, (_item, index) => index + 1);

export function outputsOf(system: System) {
  const values = system.simulator.values;
  const fm = new Map((system.simulator.fm() as Snapshot[]).map((item) => [item.channel as number, item]));
  const dab = new Map((system.simulator.dab() as Snapshot[]).map((item) => [item.channel as number, item]));
  return {
    origin: "SIMULATED",
    fm: numbers(FM_OUTPUTS).map((channel) => {
      const enabled = values[`fm.${channel}.enabled`] === true;
      const seen = enabled ? fm.get(channel) : undefined;
      return {
        channel, enabled, frequency_hz: Number(values[`fm.${channel}.frequency_hz`]),
        on_air: (seen?.on_air as boolean | undefined) ?? null, quality: (seen?.quality as string | undefined) ?? null,
        name: values[`fm.${channel}.rds_enabled`] === true ? String(values[`fm.${channel}.rds_ps`]) : null,
        deviation_peak_hz: (seen?.mpx?.deviation_peak_hz as number | undefined) ?? null,
      };
    }),
    dab: numbers(DAB_OUTPUTS).map((channel) => {
      const enabled = values[`dab.${channel}.enabled`] === true;
      const seen = enabled ? dab.get(channel) : undefined;
      const config = system.config.dabChains[channel - 1];
      const chain: DabChain | null = config === undefined || config.file === "" ? null : readDabChain(config, system.clock);
      return {
        channel, enabled, block: String(values[`dab.${channel}.block`]),
        frequency_hz: (seen?.frequency_hz as number | undefined) ?? null,
        on_air: (seen?.on_air as boolean | undefined) ?? null, quality: (seen?.quality as string | undefined) ?? null,
        label: chain?.ensemble?.label ?? (seen?.ensemble?.label as string | undefined) ?? null,
        services: (seen?.services?.length as number | undefined) ?? null,
        used_cu: (seen?.capacity?.used_cu as number | undefined) ?? null,
        chain: chain === null ? null : { link: chain.link, state: chain.state },
      };
    }),
  };
}
