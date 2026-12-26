<!-- =============================================================================
SYNWAVE-SERVER
Copyright (C) JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
GPL-3.0-or-later - see LICENSE
============================================================================= -->

<p align="center">
  <img src="images/SYNWAVE_BANNER.svg" alt="SYNWAVE-SERVER banner" width="100%">
</p>

# SYNWAVE-SERVER

<p align="center">
  <b>English</b> |
  <a href="README_spa.md">Español</a> |
  <a href="README_deu.md">Deutsch</a> |
  <a href="README_fra.md">Français</a> |
  <a href="README_ita.md">Italiano</a> |
  <a href="README_jpn.md">日本語</a> |
  <a href="README_zho.md">简体中文</a> |
  <a href="README_por.md">Português</a>
</p>

**The server of SYNWAVE: the single point that clients talk to for API, state and orchestration.**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**Honest status:** This repository is at an early stage. On a bench, it runs on a Raspberry Pi Compute Module 5. The radio part is simulated: there is no FPGA, RF stage or transmitter, and nothing is transmitted.

---

## 📋 At a glance

| | |
|---|---|
| Version | `0.1.7` |
| Maturity | Functional |
| Stack | Node.js 22.13+, TypeScript |
| Target | Linux on the compute module |
| License | GPL-3.0-or-later |
| Tests | 487 (`node --test`) |

## 📡 What it is

The server of SYNWAVE: the single point that clients talk to for API, state and orchestration.

SYNWAVE is a digital FM (87-108 MHz) and DAB (174-230 MHz) transmitter and exciter project with a low-level RF output for external power amplifiers. These are design targets, not measured figures.

## 🧩 Architecture

<p align="center">
  <img src="images/architecture.svg" alt="Architecture" width="100%">
</p>

It offers HTTP, WebSocket and MQTT, takes its contracts from SYNWAVE-CORE and never touches the hardware directly. Studio, the apps and the SDK depend on it, not the other way round.

### Verifying downloads

The packages of a release are signed with Ed25519. The public key is [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem) and the steps to check a download are in [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md).

## 🔧 What is here today

A first TypeScript server over a simulated subsystem: state, telemetry with quality and freshness, alarms, events, configuration transactions and six user roles, with tests. It tells each caller who they are and what the role allows, and tests fail when a route, a permission, an error code or a message differs from the OpenAPI and AsyncAPI contracts of SYNWAVE-CORE. Nobody can log in until a user file is given, it listens on the local computer only and no request can make it transmit. The draft API is in docs/API.md. A request to mute RF is only shown as done when three simulated readings agree; until then it is requested, and after a deadline not confirmed, with a critical alarm. For an administrator it can update the programs from the newest GitHub release or from an uploaded package, accepting only what is signed; both ways are off by default and nothing has been tried on a real machine. With a data folder set, the configuration, the alarms, the audit and the last request to mute outlive a restart; an administrator manages users with passwords and optional one-time codes (off until a user switches them on) and makes encrypted backups. The transmitter view shows the time reference with the time left without it and a "local only" lock. A program update also needs a second confirmation, the mute confirmed and the transmitter disarmed, and can be scheduled. An administrator can read the information, the log and a diagnostics document of the server and restart it, and one-time codes come with recovery codes. It also keeps the RDS settings and the traffic announcement and writes the settings text of SYNWAVE-MUX; no encoder receives them. The audit is chained with hashes and can be read by an auditor role, and it keeps a registry of simulated nodes. It also gives simulated FM and DAB readings with their history and export and lets settings be changed and rolled back, offers the figures of SYNWAVE-RF-ANALYZER read only (off until its address is set), and can tell alarms by signed webhook, syslog, e-mail and Telegram, with escalation; every channel is off until configured and has only been tried against stand-ins.

Its RDS settings also hold ways of showing the station name, texts in turns, data sources, a weekly timetable and saved presets; what SYNWAVE-MUX cannot send yet is named as such. It also has an output level timetable under a licensed limit (off from the factory; it only lowers the level, on a simulated output; a level written above the limit is refused), and it serves the multiplex editor of internet radio streaming stations, with a switch for every function: software with real audio, no RF. The network inputs and outputs of a multiplex (ZeroMQ encoders, live changes, further EDI destinations) can also be set through it; all are off until chosen. The limits of the RF analyzer raise their own warnings, each with its switch. It handles up to 8 FM and 4 DAB outputs at once (`GET /api/v1/outputs`), all of them simulated.

An app can find the server on the local network (UDP 18546): discovery is on from the factory and pairing by QR is off, an administrator switches either, and signing in is still needed. It also has level meters, the status of the multiplex at a glance, the EDI reception page of SYNWAVE-TOOLS (off until its address is set) and the calibration of the RF analyzer.

From a client an administrator changes the server settings (updates, sign-in, addresses), the general leveller and the ETI and EDI files of the stations, and switches the RF analyzer service where the installation allows it; the saved settings are part of the backups. A single programme grid (off from the factory) can bring programme, RDS, announcements and output level into one weekly calendar with holidays and dated events, keeping the earlier timetables; simulation.

Each unit can have an equipment profile (FM, DAB or both, and its power model) that only the factory fixes, with the factory operation off as shipped; what the profile excludes cannot be enabled. The screen of the equipment can be served over its USB cable by the program `hmi-bridge` (off as shipped; see docs/HMI_USB.md). Also off as shipped: roles that an administrator edits from a client, offers to resume after a mains cut or to take over as reserve (a person still arms and activates), a recorder of what goes on the air and a black box of the supervisor. RDS texts can also come from a TCP source, and the plan of the RDS2 carriers is set and shown in simulation only.

## 📸 Screenshots

Real output of the commands shown, drawn as pictures by `tools/screenshots.py` (workflow `Screenshots`). Every value is simulated, not a measurement of hardware.

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="Health and system state" width="90%">
  <br>
  <sub>Health and system state</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="Telemetry readings" width="90%">
  <br>
  <sub>Telemetry readings</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="A simulated fault and the alarm it raises" width="90%">
  <br>
  <sub>A simulated fault and the alarm it raises</sub>
</p>

## 📊 Project status

| Item | State |
|---|---|
| Structure, tests and CI | 🟡 |
| Features | 🟡 |
| Validation on real hardware | 🟡 |

🟡 started, 💡 planned, 🔴 not done.

## 📂 Repository structure

```text
SYNWAVE-SERVER/
├── .github/
│       # Workflows and templates
├── docs/
│       # Documentation and figure sources
├── images/
│       # Banner, icon and figures
├── schemas/
│       # JSON schemas
├── src/
│       # Source code
├── tests/
│       # Tests
├── tools/
│       # Repository tools and validator
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # This document in eight languages
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # Contribution, conduct, security and support
├── .gitattributes, .gitignore
│       # Git settings
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # Build configuration
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # Build, test and run launchers
├── CHANGELOG.md
│       # Change history
├── LICENSE
│       # License text
└── synwave.project.json
        # Project manifest
```

<p align="center">
  <img src="images/repository-structure.svg" alt="Repository structure" width="100%">
</p>

## 🚀 Getting started

Check the repository, then build and test it. Builds also run in GitHub Actions.

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ Safety

Nothing transmits by default. Arming is separate from configuring, the independent hardware RF inhibit has the last word, and a stale or missing value is unknown, never good. Transmitting requires a licence in most countries.

## 🔗 Related repositories

**SYNWAVE** is made of independent repositories. Each one has its own version, its own tests and its own README; this is the whole family:

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - The shared model of SYNWAVE: the contracts and definitions the other repositories build on.
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - The public documentation of SYNWAVE and the tools that draw the brand and write the README files of every repository.
* **SYNWAVE-SERVER** (this repository) - The server of SYNWAVE: the single point that clients talk to for API, state and orchestration.
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - The web application to configure and operate SYNWAVE from a computer.
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - The local console of the equipment, on an ESP32-P4 touch display.
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - A panel of its own for the bench or the wall: a 10.1 inch ESP32-P4 touch screen that works on its own and reaches the server over Ethernet or Wi-Fi.
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - The Android application to supervise and control SYNWAVE from a phone or tablet.
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - The iPhone application to supervise and control SYNWAVE, a port of the Android one.
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - The Wear OS application for alerts and a short status summary on the wrist.
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - Media ingest: sources, buffers, resampling and metadata before encoding.
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - The encoding engines of SYNWAVE, developed by the project.
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - Multiplexing per broadcast standard, for FM and DAB.
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - Scheduling and coordination of the services on air: profiles, continuity and failover.
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - The boundary between the services and the hardware: abstraction, drivers and supervision.
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - The FPGA design: the real-time part of the signal path and its hardware guards.
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - RF control: profiles, permission to transmit, calibration data and telemetry.
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - Acquisition and measurement on a coupled sample of the output signal.
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - The design files of the carrier board: converters, clocks, low-level RF and interlock.
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - The design of separate FM and DAB power amplifier stages with their filters and cooling.
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - The design of the power supplies, DC distribution, protections and power-up order.
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - The firmware of the controllers inside the modules: amplifier pallets, supplies and auxiliary supervisor.
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - The Linux image of the compute module, with its services, updates and recovery.
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - Delivery: packaging, signing, component lists, deployment and rollback.
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - Developer tools: validators, diagnostics, log analysis and laboratory helpers.
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - Simulators, conformance vectors and test benches for the whole ecosystem.
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - Client libraries for programs that use the public API of SYNWAVE.
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - Finds, installs and updates the SYNWAVE repositories on a computer, one project at a time, from the command line or a window in eight languages.

## 👤 Author

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 License

See [LICENSE](LICENSE) (GPL-3.0-or-later).
