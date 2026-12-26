# SYNWAVE-SERVER architecture

The server of SYNWAVE: the single point that clients talk to for API, state and orchestration.

It offers HTTP, WebSocket and MQTT, takes its contracts from SYNWAVE-CORE and never touches the hardware directly. Studio, the apps and the SDK depend on it, not the other way round.

Flow: Clients (Studio, apps, SDK) -> SYNWAVE-SERVER (HTTP, WebSocket, MQTT) -> Services (control and signal chain).

## Verifying downloads

The packages of a release are signed with Ed25519. The public key is [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem) and the steps to check a download are in [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md).

## Today

A first TypeScript server over a simulated subsystem: state, telemetry with quality and freshness, alarms, events, configuration transactions and six user roles, with tests. It tells each caller who they are and what the role allows, and tests fail when a route, a permission, an error code or a message differs from the OpenAPI and AsyncAPI contracts of SYNWAVE-CORE. Nobody can log in until a user file is given, it listens on the local computer only and no request can make it transmit. The draft API is in docs/API.md. A request to mute RF is only shown as done when three simulated readings agree; until then it is requested, and after a deadline not confirmed, with a critical alarm. For an administrator it can update the programs from the newest GitHub release or from an uploaded package, accepting only what is signed; both ways are off by default and nothing has been tried on a real machine. With a data folder set, the configuration, the alarms, the audit and the last request to mute outlive a restart; an administrator manages users with passwords and optional one-time codes (off until a user switches them on) and makes encrypted backups. The transmitter view shows the time reference with the time left without it and a "local only" lock. A program update also needs a second confirmation, the mute confirmed and the transmitter disarmed, and can be scheduled. An administrator can read the information, the log and a diagnostics document of the server and restart it, and one-time codes come with recovery codes. It also keeps the RDS settings and the traffic announcement and writes the settings text of SYNWAVE-MUX; no encoder receives them. The audit is chained with hashes and can be read by an auditor role, and it keeps a registry of simulated nodes. It also gives simulated FM and DAB readings with their history and export and lets settings be changed and rolled back, offers the figures of SYNWAVE-RF-ANALYZER read only (off until its address is set), and can tell alarms by signed webhook, syslog, e-mail and Telegram, with escalation; every channel is off until configured and has only been tried against stand-ins.

Its RDS settings also hold ways of showing the station name, texts in turns, data sources, a weekly timetable and saved presets; what SYNWAVE-MUX cannot send yet is named as such. It also has an output level timetable under a licensed limit (off from the factory; it only lowers the level, on a simulated output; a level written above the limit is refused), and it serves the multiplex editor of internet radio streaming stations, with a switch for every function: software with real audio, no RF. The network inputs and outputs of a multiplex (ZeroMQ encoders, live changes, further EDI destinations) can also be set through it; all are off until chosen. The limits of the RF analyzer raise their own warnings, each with its switch. It handles up to 8 FM and 4 DAB outputs at once (`GET /api/v1/outputs`), all of them simulated.

An app can find the server on the local network (UDP 18546): discovery is on from the factory and pairing by QR is off, an administrator switches either, and signing in is still needed. It also has level meters, the status of the multiplex at a glance, the EDI reception page of SYNWAVE-TOOLS (off until its address is set) and the calibration of the RF analyzer.

From a client an administrator changes the server settings (updates, sign-in, addresses), the general leveller and the ETI and EDI files of the stations, and switches the RF analyzer service where the installation allows it; the saved settings are part of the backups.

![Architecture](../images/architecture.svg)
