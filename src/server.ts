// =============================================================================
// SYNWAVE - src/server.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import { hostname } from "node:os";
import { Api } from "./api.ts";
import { AnalyzerService } from "./analyzerService.ts";
import { createSynwaveServer, updateHooks } from "./app.ts";
import { DiscoveryResponder } from "./discovery.ts";
import { VERSION } from "./status.ts";
import { LogBook } from "./logbook.ts";
import { RESTART_EXIT, RESTART_MIN_UPTIME_S, type Maintenance } from "./maintenance.ts";
import { startMqtt } from "./mqtt.ts";
import { anyChannel } from "./noticeConfig.ts";
import { Notices } from "./notices.ts";
import { loadSecurity } from "./security.ts";
import { ServerSettings } from "./serverSettings.ts";
import { System } from "./system.ts";
import { UpdateManager } from "./update/manager.ts";

const log = new LogBook();
log.capture(console);
// The environment, with what an administrator saved from a client laid over it.
const settings = ServerSettings.load();
const config = settings.config;
const system = new System(config);
// Subscribed before the first reading of the loop, so that no new alarm goes untold.
const notices = anyChannel(config.notices) ? new Notices(system, config.notices) : null;
const api = new Api(system, loadSecurity(config.securityFile));
api.displayTime.start();
const maintenance: Maintenance = {
  log, restart: () => process.exit(RESTART_EXIT), restartMinUptimeS: RESTART_MIN_UPTIME_S, analyzer: AnalyzerService.from(process.env),
};
const updates = new UpdateManager(config.update, undefined, undefined, updateHooks(system));
createSynwaveServer(api, updates, maintenance, settings).listen(config.port, config.host, () => {
  console.log(`SYNWAVE-SERVER listening on http://${config.host}:${config.port} (simulated ${config.backend === "supervisor" ? "subsystem, supervisor link" : "subsystem"}, transmit inhibited)`);
});
// Answering the apps that look for the server: only while its switch is on.
const discovery = new DiscoveryResponder(system.pairing.discoveryPort, () => ({
  name: hostname(), port: system.pairing.publicPort, version: VERSION, cert: system.pairing.fingerprint(),
}));
system.pairing.watch((switches) => discovery.set(switches.discovery));
setInterval(() => {
  system.tick();
  void notices?.flush();
  void system.rdsSources.tick();
}, config.samplePeriodMs);
// A backup is made when one is due; nothing happens without a folder for them.
void api.backups.tick();
setInterval(() => void api.backups.tick().catch((error: unknown) => console.error("backup tick:", (error as Error).message)), 60_000);
// The RF analyzer, only when an address is configured; a poll that fails is shown, never thrown.
if (system.analyzer.enabled) {
  void system.analyzer.poll();
  setInterval(() => void system.analyzer.poll(), config.analyzer.pollMs);
}
// The scheduled installation and the periodic search; an error there never stops the server.
setInterval(() => void updates.tick().catch((error: unknown) => console.error("update tick:", (error as Error).message)), 60_000);
if (config.mqttUrl) {
  const broker = startMqtt(config.mqttUrl, system, config.mqttSecurity);
  maintenance.mqttConnected = () => broker.connected;
}
