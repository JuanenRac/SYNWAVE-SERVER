// =============================================================================
// SYNWAVE - src/hmi/config.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Settings of the USB link with the screen (hmi-bridge), read from the environment. See docs/CONFIGURATION.md.
import { join } from "node:path";
import type { PhoneConfig } from "./phone.ts";
import type { PanelSettings } from "./views.ts";

export interface BridgeConfig {
  /** The link itself: off as shipped. */
  enabled: boolean;
  /** "auto", a device path or COMn. */
  port: string;
  /** The server of this computer, plain HTTP on the loopback address. */
  server: string;
  /** A file that holds only the token the bridge reads and mutes with. */
  tokenFile: string;
  pollMs: number;
  /** The mute ordered from the screen. */
  mute: boolean;
  /** Requests of the screen to the API, with the session of the person at the screen. */
  api: boolean;
  /** A request or a subscription of the screen without a session goes with the token of the bridge. */
  apiToken: boolean;
  /** Events, telemetry and levels pushed to the screen. */
  live: boolean;
  /** Phones paired with the screen: off as shipped. */
  phone: PhoneConfig;
  /** Settings given to the screen (CONFIG); null: none. */
  panel: PanelSettings | null;
}

export function loadBridgeConfig(env: NodeJS.ProcessEnv): BridgeConfig {
  const flag = (name: string, factory: boolean) => {
    const value = env[name] ?? "";
    if (value === "") return factory;
    if (value !== "0" && value !== "1") throw new Error(`${name} is 0 or 1`);
    return value === "1";
  };
  const whole = (name: string, factory: number, low: number, high: number) => {
    const value = env[name] ?? "";
    if (value === "") return factory;
    if (!/^[0-9]{1,6}$/.test(value) || Number(value) < low || Number(value) > high) throw new Error(`${name} is a whole number from ${low} to ${high}`);
    return Number(value);
  };
  const server = env.SYNWAVE_HMI_SERVER || `http://127.0.0.1:${env.SYNWAVE_PORT || "8470"}`;
  if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(server)) throw new Error("SYNWAVE_HMI_SERVER must be of this computer, such as http://127.0.0.1:8470");
  const port = env.SYNWAVE_HMI_PORT || "auto";
  if (!(port === "auto" || /^COM[0-9]{1,3}$/.test(port) || port.startsWith("/dev/"))) throw new Error("SYNWAVE_HMI_PORT is auto, a /dev path or COMn");
  const idle = whole("SYNWAVE_HMI_SESSION_IDLE_S", 0, 0, 1800);
  if (idle !== 0 && idle < 60) throw new Error("SYNWAVE_HMI_SESSION_IDLE_S is 0 or from 60 to 1800");
  return {
    enabled: flag("SYNWAVE_HMI_USB", false),
    port,
    server,
    // a service manager may hand the token over as a credential
    tokenFile: env.SYNWAVE_HMI_TOKEN_FILE || (env.CREDENTIALS_DIRECTORY ? join(env.CREDENTIALS_DIRECTORY, "hmi.token") : ""),
    pollMs: whole("SYNWAVE_HMI_POLL_MS", 1000, 200, 2000),
    mute: flag("SYNWAVE_HMI_MUTE", true),
    api: flag("SYNWAVE_HMI_API", false),
    apiToken: flag("SYNWAVE_HMI_API_TOKEN", true),
    live: flag("SYNWAVE_HMI_LIVE", false),
    phone: {
      enabled: flag("SYNWAVE_HMI_PHONE", false),
      control: flag("SYNWAVE_HMI_PHONE_CONTROL", true),
      windowS: whole("SYNWAVE_HMI_PHONE_WINDOW_S", 120, 30, 600),
      // a service manager may name the directory of its state
      file: env.SYNWAVE_HMI_PHONE_FILE || (env.STATE_DIRECTORY ? join(env.STATE_DIRECTORY, "phones.json") : ""),
    },
    panel: flag("SYNWAVE_HMI_PANEL_CONFIG", false)
      ? {
          ledEnabled: flag("SYNWAVE_HMI_LED_ENABLED", true),
          brightness: whole("SYNWAVE_HMI_LED_BRIGHTNESS", 64, 0, 255),
          maxCurrentMa: whole("SYNWAVE_HMI_LED_MAX_CURRENT_MA", 400, 1, 400),
          ledReport: flag("SYNWAVE_HMI_LED_REPORT", true),
          sessionIdleS: idle,
        }
      : null,
  };
}
