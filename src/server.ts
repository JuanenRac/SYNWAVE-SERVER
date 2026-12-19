// =============================================================================
// SYNWAVE - src/server.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D)
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import { createSynwaveServer } from "./app.ts";
import { loadConfig } from "./config.ts";
import { startMqtt } from "./mqtt.ts";

const config = loadConfig();
createSynwaveServer().listen(config.port, config.host, () => {
  console.log(`SYNWAVE-SERVER listening on http://${config.host}:${config.port}`);
});
if (config.mqttUrl) {
  startMqtt(config.mqttUrl);
}
