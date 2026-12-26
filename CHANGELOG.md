# Changelog

All notable changes to this project are documented here.

## [Unreleased]

## [0.1.7] - Audio processor, meters and listening, every screen page over USB, clock and paired phones

- Project manifest: maturity `functional` and evidence `bench`. The notes and the README files say what has been seen on real hardware and what is still simulated.
- End to end test of the USB link: the screen reads the time of the server with its own code.
- Screen of the equipment on its cable: with signing in by PIN off (as shipped), its token (`"panel": true`), used from this computer, may programme and configure with nobody signed in, so that the whole of FM and DAB is edited on the screen. Turning `panel.pin` on brings the PIN back. Network screens, phones and Studio are as before.
- Clock of the screens: with internet time off, the time of the computer is given as it is, also where the system does not say it is synchronised (`synced` false), and `computer_utc_ms` and `computer_synced` are always given.
- `hmi-bridge`: `SYNWAVE_HMI_API` is on as shipped, so that a screen on the USB cable works every page with the permissions of the server; `SYNWAVE_HMI_API=0` switches it off. The link itself and phone pairing stay off as shipped.
- Clock of the screens: `GET /api/v1/time` gives the time, the time zone (that of the computer until one is chosen, summer time included) and whether it can be trusted; `POST /api/v1/time` chooses the zone, switches the internet time on or off and names its NTP server (permission `programme`); `GET /api/v1/time/zones` lists the zones. The internet time (on as shipped, `pool.ntp.org`) is an SNTP query that never sets the clock of the computer. With neither it nor a synchronised system clock no time is given; on Windows only the query counts.
- Meters and listening at chosen points (`/api/audio`): for a streaming station what arrives, what goes into the encoder and what comes out of it; for a unit of the audio processor its input and output. Listening is off as shipped, switched by who configures, one point at a time for each client; a point is marked as simulated unless the station service measures that very audio. The screen listens over the USB cable (16 kHz, one channel).
- Every page of the screen over the USB cable: with `SYNWAVE_HMI_API=1`, a request or a subscription of the screen without a person signed in goes with the token of the bridge, so the screen needs no server address nor token; the server decides what it may, as over the network. `SYNWAVE_HMI_API_TOKEN=0` switches it off. Fixed: a route whose name only starts like a stream (`/api/v1/streams`) is passed on. The PC bench gives its simulated unit a model name. Tested on a PC.
- Audio processor (`/api/processor`), FM and DAB apart, one unit for each channel: stages and settings of the FM processor of SYNWAVE-BROADCAST and of the DAB loudness leveller of SYNWAVE-MUX, switch and bypass, factory and saved presets, level, loudness, gain reduction, spectrum and MPX meters (also pushed on `/ws`), kept in the data folder and carried by the backup. Off as shipped. Simulation only: the settings do not reach `synwave-fm` nor the multiplexer yet; for FM each unit gives the lines of the configuration file of `synwave-fm`.
- Audio processor (`/api/processor`), FM and DAB apart, one unit for each channel: stages and settings of the FM processor of SYNWAVE-BROADCAST and of the DAB loudness leveller of SYNWAVE-MUX, switch and bypass, factory and saved presets, level, loudness, gain reduction, spectrum and MPX meters (also pushed on `/ws`), kept in the data folder and carried by the backup. Off as shipped. Simulation only: the settings do not reach `synwave-fm` nor the multiplexer yet; for FM each unit gives the lines of the configuration file of `synwave-fm`. The screen reaches it over the cable through the API, like every other page.
- Phones paired with the screen over its Wi-Fi, off as shipped (`SYNWAVE_HMI_PHONE`): `hmi-bridge` ends an encrypted channel (P-256, HKDF, AES-256-GCM) that the screen only carries, pairs a phone with the code of a short window opened at the screen, keeps and revokes paired phones, and passes their requests to the API with the session of the person, who has the same rights as in any client. `SYNWAVE_HMI_PHONE_CONTROL=0` leaves reading and switching the RF off only. Tests on a PC only; not tried with a screen or a phone.
- Audio sources of the DAB chain: a backup input with its times, `test:` signals, a stereo alarm and packet data sources, each taken only while the chain service lists it in `source_fields`, and all off unless written. The reading says the backup state and the stereo fault.
- `GET /api/v1/clock` says `time_quality` (`SYNCED`, `HOLDOVER`, `UNSYNCED`); `SYNWAVE_TIME_HOLDOVER_S` sets how long the time counts as holdover (24 hours).

## [0.1.6] - Screen over USB, equipment profile, programme grid and RDS2 plan

- The preference `rds_profile` also takes `rds2`: everything of `complete` and the plan of the RDS2 carriers. It is only a view.
- An alarm number of a node that is not in the catalog of the bus raises the warning `NODE_ALARM_UNKNOWN` (606), with the node and the number; nothing is dropped. Simulated nodes.
- `GET /api/v1/clock`: the time reference and the used tuning range of the OCXO with the date it is expected to run out. Simulation.
- Single programme grid (`/api/grid`), off as shipped: programme, RDS preset and timed texts, announcements and output level by slots of a weekly calendar with holidays and by dated events. While on, what it sets goes before the earlier timetables; the rest and their manual overrides work as before. `GET /api/grid/import` proposes a grid from the current timetables without changing them, `GET /api/grid/preview` shows what is coming, and a backup carries it. Simulation only.
- Equipment profile: `GET /api/v1/equipment` says what the unit is for (FM, DAB or both), its power model and the functions available. Until the factory fixes one, everything is available.
- Fixing the profile is an operation of the factory, apart from the normal users: off as shipped (`SYNWAVE_FACTORY_MODE`), with the permission `factory` that no role holds, only with a token of the security file, a reason, a confirmation and the RF off.
- With a profile, a channel of an excluded band cannot be enabled or armed, a multiplex is not applied without DAB and the ceiling of the output level stays within the power model. Nothing is removed and stored settings are kept.
- RDS data sources: a new `tcp` source reads one line from `tcp://host:port` (`artist<TAB>title`, `artist - title`, a text or JSON with a path), with the same size, time and internal-host limits as the others. Off as every source.
- RDS data sources: new filters, off as a source starts: `strip_brackets`, `min_chars` and `hide_words` (an item with one of them is not shown). Brackets of a template left empty by a missing artist or title are removed.
- Fixed: `blocked_words` of a data source takes out whole words only, so a short word no longer cuts longer ones; a text that is not UTF-8 is read as Latin-1 instead of showing `?`.
- RDS2 additional carriers (`rds2` of the RDS settings): the plan is set, checked against its limits and shown with the order text an encoder would be given. Off as shipped, simulation only, sent nowhere.
- README files and architecture page (eight languages) brought up to date: the equipment profile, the screen over USB, editable roles, continuity offers, recorder, black box and the RDS additions.

## [0.1.5] - Editable roles, continuity offers, recorder, black box and two more signed packages

- The signing tool also signs the packages of SYNWAVE-BROADCAST and SYNWAVE-CONTROL, which the install command of SYNWAVE-OS verifies.
- The administrator has the permission `programme` from the factory, so that it can launch and end the emergency warning. Roles set in the security file, changed from a client or restored from a backup stay as they were.
- The screen of the equipment over its USB cable, off as shipped (`SYNWAVE_HMI_USB`): the program `hmi-bridge` finds it (USB 303a:1001), reconnects, and sends the live state, its lists and its settings; the mute of the screen is the order of the web, with its permission, confirmation and audit line. Linux and Windows. See docs/HMI_USB.md.
- Over that cable, both off as shipped: requests of the screen to the API with the session of the person at the screen (`SYNWAVE_HMI_API`), and events, telemetry and levels pushed to it (`SYNWAVE_HMI_LIVE`). SYNWAVE-HMI does not use these yet.
- `node tools/run_pc.mjs` starts the server (simulated, this computer only) and the screen link on a PC without systemd.
- Roles from a client, off as shipped (`SYNWAVE_ROLES_EDIT`): `POST /api/admin/roles` changes which roles may do each action, confirmed, at once and audited with the list before and after; `GET /api/admin/roles` says what may be changed. Arming, transmitting and the output ceiling need a second switch (`SYNWAVE_ROLES_EDIT_AIR`), who administers never changes and nobody loses the mute. The changed lists are part of the backups.
- After a mains cut or as the reserve unit, off as shipped (`continuity.enabled`): `GET /api/continuity` and the events `RESUME_OFFERED`, `STANDBY_OFFERED` and `PEER_ALARM` show what the supervisor of SYNWAVE-CONTROL offers. It only offers: a person still arms and activates.
- Reports between a unit and its reserve, off as shipped: `POST /api/continuity/peer` takes them with a token of its own (`SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256`) and `SYNWAVE_CONTINUITY_PEER_URL` sends this unit's.
- Recorder of what goes on the air (`synwave-recordd` of SYNWAVE-MEDIA), off as shipped (`recorder.enabled`): `/api/recorder` gives its state, recordings and marks, adds marks, orders confirmed exports and hands over files, by role and audited.
- Alarms of severity ERROR or CRITICAL and emergency warnings can be marked in the recording (`recorder.mark_alarms`, off as shipped), so that what was recorded around them is kept longer.
- Black box of the supervisor, off as shipped (`SYNWAVE_BLACKBOX_DIR`): `/api/blackbox` lists its captures, hands them over and marks those to keep; a new capture is announced (`BLACKBOX_CAPTURED`).

## [0.1.4] - Emergency warning routes, updates from a client and MUX remote control

- Emergency warning: a warning in force can survive a restart of the server (`ews.resume`, `SYNWAVE_EWS_RESUME`, off as shipped). It comes back with the RDS signalling, the order file and its end time; it is dropped when its time is over, it is switched off, the kept file cannot be read or the clock reads earlier than its launch.
- Emergency warning: the area it is for can be named (`ews.area`, `SYNWAVE_EWS_AREA`, empty as shipped) and is added to the warning text, within the 64 characters of RDS.
- Fixed: a multiplex with signalling (`[component]`, `[linkage]`, `[frequency]`, `[other_service]`, `[change]`), packet mode data services or a data service with a 32-bit SId could not be applied from a client (`unknown section`).
- Remote control of the multiplexer (SYNWAVE-MUX `control_listen`): `GET` and `POST /api/multiplex/control` show the multiplex in use and change labels, programme type, announcements, inputs and destinations, and order a reload or a reconfiguration while running, for each of the four multiplexes. Off as shipped (`stations.mux_control`), this computer only, engineer or administrator, confirmed and audited.
- `GET /api/mux-status` says for each multiplex whether a reconfiguration is under way and how many were made.
- `GET /api/broadcast` adds `supervision`, from the status file of `synwave-broadcastd` (`SYNWAVE_BROADCASTD_STATUS_FILE`, off when empty): the source on air, alarms, refused readers and, for each source, how long it has been silent, whether a TCP source is connected and whether it could be opened.
- Fixed: saved server settings that a version cannot use (after going back to an earlier one, or not fitting the installation) are no longer lost at the next change; they stay in the file for the version that uses them.
- Updating an existing installation is tested: the data folder that 0.1.3 writes starts with nothing set aside, the same users, settings, switches and audit chain, and every new function off.
- `GET /api/broadcast`: what SYNWAVE-BROADCAST says it is generating (multiplex figures, RDS, UECP and warning), from its status file (`SYNWAVE_BROADCAST_STATUS_FILE`, off when empty). Read only.
- Emergency warning (EWS), off as shipped: `GET` and `POST /api/v1/ews`, launched and ended by a person with a confirmation (on a screen with PIN sign-in, the person's own session). On FM the RDS carries programme type 31 and the warning text, `SYNWAVE_EWS_FILE` hands the order to SYNWAVE-BROADCAST, and, when switched on too, each programme with an emergency file plays it. Text, audio and longest time are server settings; it never arms, activates or mutes the transmitter and ends with a restart.
- RDS day and month names (`station_language`) in ten more European languages the RDS character set can write: Dutch, Danish, Swedish, Norwegian, Finnish, Catalan, Polish, Czech, Romanian and Hungarian (written without accents, like the rest).
- RF analyzer: its measurement campaigns and FM history are reached through the server (`/api/analyzer/campaigns`, `/campaigns/run`, `/campaigns/compare`, `/fm/history`), reports in CSV and PDF keep their content type, and the parts `fm_figures`, `fm_itu` and `fm_history` of its report can be switched on or off.
- Packages of the operating system (Debian) from a client, administrator only and off by default (`SYNWAVE_UPDATE_SYSTEM`): list what would change, then upgrade exactly that list in two steps with the transmitter muted and disarmed; never a new release of the distribution and never a restart of the machine by itself.

- Updates of every program of the machine: besides the server and Studio, the RF analyzer, the multiplexer and station service, the encoder, the tools, the operating system files and the update agent itself can be searched on GitHub or uploaded as a signed package, installed, restarted and taken back. Parts the machine does not have are refused (`not_installed`).

## [0.1.3] - Server settings and restart from a client, and backups that keep them

- Stations: the general loudness leveller and the writing of ETI and EDI to files can be changed from a client (`POST /api/stations/leveller` and `/api/stations/files`, audited), and a station takes `leveller`.
- Screenshots of the README taken again from the current programs.
- Server settings from a client: the ways of updating (upload and GitHub), signing in (PIN of the screen, limits of failed sign-ins, days of the audit) and the addresses of the broker, the analyzer, the station service and the notice channels can now be changed. Addresses are checked strictly, a password or token of the installation never goes to another computer, and what may carry a secret is shown without its path and query.
- The saved server settings (`server-settings.json`) are part of the backups and come back with a restore; `verify` counts them and `restore` names the ones this installation cannot take.
- Restart from a client: refused to the token of the screen, and refused (`restart_too_soon`) during the first 75 seconds after a start, so that the service manager never takes restarts for a failure.
- RF analyzer service of the machine: `POST /api/admin/system/analyzer` switches it on or off where the installation allows it (`SYNWAVE_CONTROL_DIR`), with confirmation and audit; `GET /api/admin/system` says how it is.
- The routes of the server settings limit how many requests one address may send (120 a minute).
- The result of a multiplex order is no longer missing from the audit when the next order arrives right after it.

## [0.1.2] - Encoder choice of each station

- Settings of the server from a client: `GET` and `PUT /api/admin/settings` (administrator only, audited) list them in groups and change those that open no network, lower no protection and do not touch the transmitter. What is saved goes to `server-settings.json` of the data folder, lies over the environment and survives a restart.
- Length of a session (`session.duration_s`, 300 to 604800 s, 43200 from the factory) and of a PIN session of the screen (`panel.session_s`) can be changed there and hold at once for new sessions.

## [0.1.1] - Encoder choice of each station

- Streaming stations: the encoder of a station (`encoder`) and its psychoacoustic model (`psy_model`) are accepted and passed to the station service, only with known values; what each encoder can do reaches the clients as the service publishes it.
- README (eight languages): discovery on the local network on from the factory, level meters, multiplex status, EDI reception page and calibration of the RF analyzer; test count.

## [0.1.0] - Level meters, multiplex and reception status, network discovery and analyzer calibration

- Level meters: `GET /api/levels` and the event stream `GET /api/levels/stream` (1 to 30 a second) give peak, RMS, held peak and clipping of the streaming stations, the DAB chain and the simulated FM audio and MPX, each marked when simulated; `SYNWAVE_LEVEL_STREAMS=0` switches the stream off.
- Multiplex at a glance: `GET /api/mux-status` says which stations have sound and their level, the size and growth of the ETI and EDI files and the processor and memory of the services.
- EDI reception: `GET /api/reception` and its switches (service multicast, announcement, labels, format, each service), off until the address of the reception page of SYNWAVE-TOOLS is written.
- RF analyzer: level calibration from a client (`/api/analyzer/calibration`), a saved profile spans 5 MHz unless said.
- Audio sources of the DAB chain: `psy_model`, `resample` and `input_rate`, passed on only to a chain service that says it takes them.
- Pairing a phone by QR and discovery on the local network (UDP 18546): pairing is off and discovery is on from the factory, and an administrator switches either.
- Simulated audio is quieter, so that level meters have room: programme level around -18 dBFS and peaks of the level stream never above -9 dBFS.

## [0.0.9] - Stricter certificate switch of streaming stations

- Streaming stations: `tls_verify` of a station is passed to the station service only as true or false; the certificate check of `https` addresses, its states (`tls`, with the HLS warning) and the alarm `CERTIFICATE` are documented.

## [0.0.8] - 8 FM and 4 DAB outputs, RDS and level timetables, audio sources of the DAB chain

- Up to 8 FM and 4 DAB outputs at once: `GET /api/v1/outputs` lists all of them; each multiplex may have a chain service of its own (`SYNWAVE_DAB_CHAIN_FILE_2` to `_4`, `SYNWAVE_DAB_APPLY_FILE_2` to `_4`), named with `channel` in the multiplex routes and listed in `chains` of the DAB telemetry; the simulated readings cover every channel in use. A unit with one multiplex answers as before.
- RF analyzer limits: every check is now on as shipped, pilot, frequency and transmitter identification too; identification raises nothing until a list of expected transmitters is written.
- DAB chain: the audio sources of the chain can be chosen through `multiplex.apply` with `sources` (same permission and confirmation as a multiplex, switch `sources`), and the chain reading carries the codec, input kind, channel mode, audio state, restarts and VU levels of each, and `audio_settings`.
- Users who may only read are no longer told the EDI destination addresses (telemetry, settings, chain network and station report) nor the addresses of audio inputs.
- RF analyzer limits: `GET /api/analyzer/alarms` is limited to 600 requests a minute from one address, apart from the orders.
- RF analyzer limits: FM mask, modulation error ratio, echo beyond the guard interval, deviation, pilot, frequency and transmitter identification raise their own warnings, next to the DAB mask; each has its switch and limit (`GET` and `POST /api/analyzer/alarms`), kept and part of the backup. `POST /api/analyzer/options` switches parts of the analyzer's report and chooses a SIMULATED fault of its synthetic signal. They change nothing on the transmitter. Tried against a pretend analyzer and synthetic signals only.
- README (eight languages) and architecture page: what the repository does today and the current number of automated tests.
- CI: a push starts the workflow only on `main`, so a pull request is checked once.
- Network settings of the DAB chain from the server: `POST /api/stations/network` (switch `network`) for the multiplex of the stations, `multiplex.apply` also takes `network`, and the telemetry and the view of the multiplex say `network` and `takes_network`.

- A level written by hand above the licensed limit is now refused with the reason and the limit, instead of being taken and cut at the output.
- Multiplex editor of the streaming stations: every function has a switch (`POST /api/stations/switches`, kept in the data folder and the backups, audited); an order of a function that is off is refused with `feature_off`, and turning something off never is. `channel_mode` of a station is checked and passed to a station service that says it takes it.
- DAB chain: `GET /api/v1/telemetry/dab` shows the further EDI destinations, the live multiplex changes, the levels of a ZeroMQ encoder and the input state `disabled` (a chain with that state was read as invalid before).
- Reading the data sources of RDS and the output level timetable is rate limited, as their orders already were.
- Output level timetable (off from the factory): weekly slots, date exceptions, an override until a set time and a ramp, under a licensed limit the administrator sets. It only lowers the level, switches nothing on and is audited. Simulated output only.
- RDS: a name frame or a timed name may hold placeholders longer than 8 characters; only the rest has to fit, and the result is cut once filled.
- History: the factory value is now 24 hours (`system.history_days` 1) instead of 30 days, still editable. An installation that never chose and already holds more than two days keeps 30, so that nothing is removed by the upgrade.
- RDS: the settings now also hold the ways of showing the station name (static, timed frames, scrolling, word by word, blocks, with alignment), radio text messages in turns (by time or by times sent, one turn in N, alternatives, days of validity), `{station}`, the time and date (`{time}`, `{date}`, `{weekday}`, `{wd}`, `{day_month}`, in the language of the station; nothing of them while the clock is not synchronised, see `SYNWAVE_CLOCK_SYNC_FILE`), the FM frequency in several forms (`{freq}`, `{freq_fm}`, `{freqfm}`, `{fm_freq}`, `{freq_mhz}`, from the transmitter or by hand), a timetable of saved presets (week grid, dated exceptions, override until a time, default; the PI stays unless allowed), timed messages with priority, the order of the groups, the injection level and up to 8 saved presets. Each feature has its own switch (`switches`, and `enabled` of a frame, message, timed text or slot); timed texts, the timetable and data sources start off. A request with only the earlier settings keeps the rest. `unsupported` of `GET /api/v1/rds` names what SYNWAVE-MUX cannot send yet; the display modes and the messages in turns are among it. The encoder text gains `rds_level` and, when set, `rds_sequence`.
- RDS data sources (`/api/rds/sources`): an MQTT topic, a JSON answer over HTTP, the title of an Icecast or Shoutcast stream or a watched file give the station name and the radio text through templates, with priority, age limit, fallback text, word filter and text changes, and a test of each one. All start off. TLS unless said otherwise, internal hosts only when named in `SYNWAVE_RDS_SOURCE_HOSTS`, files only in `SYNWAVE_RDS_SOURCE_DIR`, passwords never given out. A source never raises a traffic announcement. Tried against stand-ins of this computer only.
- Preferences: `rds_profile` keeps how much of the RDS editor each user sees; it grants nothing.

- History: the days kept (`system.history_days`) are now limited by the disk. `GET /api/v1/settings` carries `history_space` (bytes of a day, bytes used and the most days there is room for, a tenth of the volume left free), and raising the setting above it is refused. The factory value stays 30 days.
- RF analyzer: the account with the role `service` may also tune the receiver (reception only), not from the screen.

## [0.0.7] - Screen PIN, level ceiling and DAB multiplex apply

- Copy of the server contract of SYNWAVE-CORE: it now describes `rows` and `cols` of the analyzer waterfall and its `INVALID_SCHEMA` answer. No change of behaviour.
- RF analyzer: `POST /api/analyzer/tuning` sets the frequency, width and gain of the receiver from a client (reception only), with the role that configures or administers and an entry in the audit. The analyzer is now asked every 500 ms by default (it was 2000). Tested against a pretend analyzer.
- `GET /api/stations/levels` and the orders `ensemble`, `order`, `output`, `setups` and `preview` under `/api/stations`, with the same roles and audit as the other station orders.
- A refused station order now passes the code and the numbers of the reason (`code`, `params`), so that a client can say it in its own language.
- RF analyzer: `GET /api/v1/analyzer/waterfall` takes `rows` and `cols` to deliver the waterfall already reduced, keeping the strongest level of each stretch. Without them the answer is the same as before. Tested against a pretend analyzer.
- Streaming stations: `sbr` (HE-AAC) is passed to the station service when a person writes it in an add or a change, as true or false only; off as shipped and never added by the server. It has only been checked with software decoders and needs a station service that offers it.
- `tools/sign_package.mjs` also signs the wheel of SYNWAVE-RF-ANALYZER, so that the installer of SYNWAVE-OS can verify it.
- The administrator, as well as the engineer, may add, change and remove streaming stations (permission `configure` or `administer`). A PIN session of the screen still may not.
- README (eight languages): the number of automated tests is the one the CI of main runs.

## [0.0.6] - Screen PIN, level ceiling and DAB multiplex apply

- The orders for the streaming stations are limited per address, 60 a minute by default (`SYNWAVE_STATION_ORDERS_PER_MINUTE`).
- A PIN session of the screen no longer has the permission `configure`, so it cannot apply or take back a DAB multiplex, nor replace programmes, streams, stations, RDS settings or the timetable. It still writes the settings of the equipment with the permissions of its person (`equipment_settings` in `GET /api/v1/me`). The copy of the server contract follows SYNWAVE-CORE.
- The length of a body sent on to the station service is counted as bytes of that body.
- DAB+ streaming stations of SYNWAVE-MUX from the server (`/api/stations`): the list with what each one plays, its levels, title and alarms; adding, changing and removing with their logos (permission `configure`, the engineer by default, audited); listening to a station and playing one on the audio output of the computer. Off unless `SYNWAVE_STATIONS_URL` and `SYNWAVE_STATIONS_TOKEN_FILE` are set; the address has to be of this computer. These routes are not in the OpenAPI contract yet. Tried against a stand-in only.
- Screen of the equipment, with PINs on: arming and activating from a PIN session behind `SYNWAVE_PANEL_ARM=1` (off by default, simulation only); clearing a fault from it for the roles that may; the session now ends after `SYNWAVE_PANEL_SESSION_S` seconds with nobody there, with `POST /api/auth/pin-touch`; `GET /api/auth/panel` says how PINs work and whether the unit was ever set up; a token marked `"panel": true` may only read and mute; its orders are audited with the reason `screen`. A user with two-factor may use a PIN.

- A multiplex configuration can be applied to the DAB chain service of the same computer and taken back (`GET` and `POST /api/v1/dab/multiplex`, `POST /api/v1/dab/multiplex/revert`), with the permission `configure`, a confirmation and the order and its result in the audit. Off unless `SYNWAVE_DAB_APPLY_FILE` is set. Simulation; not tried on hardware.
- The ceiling of the output level is now changed, in either direction, only with the permission `level_ceiling` (administrator), and by default nothing is armed while no ceiling is in force: `INVALID_STATE` with reason `no_level_ceiling`. `SYNWAVE_REQUIRE_CEILING=0` switches that requirement off. Simulation only.
- The copy of the server contract (`schemas/synwave-server.yaml`) follows SYNWAVE-CORE: which routes answer `ArmLocked` and `PlanConflict` and how the events of a boot are numbered.
- `arm-request` and `activate-request` answer `CLOCK_NOT_READY` or `REFERENCE_REQUIRED` (423) when the supervisor reads the clocks or the time reference as not met, and nothing is sent. The events of a boot are numbered from 1, so `GET /api/v1/events?sequence=0` gives all of them; before, the first one could not be asked for. A test lists the codes of the answers that no part of the server gives.
- With the supervisor link, the ceiling of the output level is sent to the simulated supervisor and there is one ceiling: `GET /api/v1/transmitter/level-ceiling` and the reading `frequency.level_ceiling` give what it holds, a refused or unanswered order changes nothing and is audited, and nothing is sent again. Simulation only.
- **PIN sign-in for the screen of the equipment.** `POST /api/auth/pin` and `/api/auth/pin-login`, off unless `SYNWAVE_PANEL_PIN=1`: the server checks the PIN, the session is short, works only on `/api/v1` and never raises the output ceiling or administers. Few tries, and ten wrong ones in a row remove the PIN.

- A change of the version now rehearses in GitHub Actions the upgrade from the latest published release on arm64 (container, not the board), with data, way back and restore.
- API: `GET` and `POST /api/v1/transmitter/level-ceiling` (action `ceiling.set`): the stored ceiling of the output level. Only with the RF off. Lowering it needs `inhibit`; raising it or setting the first one needs the new permission `level_ceiling` (administrator) and a confirmation. It is audited, kept across restarts and not changed by a backup. The reading `frequency.level_ceiling` gives it, or unavailable while none is set. Simulation only.
- With the supervisor link, the loads switched off (`supply.load_shed`) and the running hours of each fan are the readings of the simulated supervisor in place of pretend ones, `GET /api/v1/telemetry` also carries `supervisor` (service USB, front LEDs, fan test, fan record and notices) and `PWR_LOAD_SHED` and `FAN_CHANGE_DUE` are raised as warnings that change nothing. What it does not say is unknown, never zero. The contracts of SYNWAVE-CORE are synced. Simulation only.
- `POST /api/v1/clock/holdover/renew`: a person with the `arm` permission renews the time without a time reference, for FM only and with `confirm` true. Refused while a DAB channel is enabled, with the local only lock, without a fresh reading or without a configured period; it arms and starts nothing, and accepted and refused orders are in the audit. Simulation only. The contracts of SYNWAVE-CORE are synced.
- README (eight languages) and project manifest: Node.js 22.13 or newer is needed; the number of automated tests of the CI.
- Catalogs of SYNWAVE-CORE synced (quantities 1.2, faults 205 and 304): the readings add the heatsink base temperature, the running hours of each fan, the loads switched off and the stored ceiling of the output level, all simulated; nothing sheds loads or applies the ceiling.
- Database of the data folder (`synwave.db`, the SQLite of Node.js, no new package): the whole audit is kept there for a year (`SYNWAVE_AUDIT_RETENTION_DAYS`), written line by line, checked in full by `GET /api/v1/audit/verify` (a changed or removed line is located, the first ones too) and cut by age with an `audit.cut` line. The first start takes in the audit of `state.json`, keeping a copy of the file; `state.json` still carries the newest lines, so going back a version loses nothing. Schema steps run after a copy of the database; a damaged one is kept aside. Needs Node.js 22.13 or newer. Tried with the data of the 0.0.5 package.
- DAB chain service (simulation): with `SYNWAVE_DAB_CHAIN_FILE` set, `GET /api/v1/telemetry/dab` also carries `chain`, read from the statistics file of SYNWAVE-MUX on the same computer (ensemble, sub-channels, frames, restarts and age). Off by default, read only, with no new route. An old, missing or invalid file is unknown, never the last figures. The contracts of SYNWAVE-CORE are synced.
- Arm, activate and stop from end to end, simulation only: `transmitter/arm-request`, `activate-request` and `stop`, each shown as asked, confirmed by a reading, refused or unconfirmed. Arming is off unless `SYNWAVE_ARM_ENABLED=1` with the simulated supervisor; nothing arms or activates by itself, an unconfirmed order asks a mute, and stop and mute are always available. The contracts of SYNWAVE-CORE are synced.
- Link with the supervisor of SYNWAVE-CONTROL (`SYNWAVE_BACKEND=supervisor`, `SYNWAVE_SUPERVISOR_SOCKET`; the default stays the simulator): the RF state and the three mute readings come from it, a request to mute is sent to it and confirmed only by a later reading, and a critical alarm sends it too. Without an answer everything about the RF is unknown and `SUPERVISOR_HEARTBEAT_LOST` is raised. No order to arm or to transmit exists. Simulation only.
- README (eight languages): readings, analyzer and alarm notices under what is here today and the number of automated tests.
- Check before putting the unit to work (`GET /api/v1/preflight`): what holds, what blocks and what nobody can tell; it cannot arm.
- Report of a month (`GET /api/v1/reports/monthly`): hours recorded and with forward power, interruptions, alarms and requests to mute, from simulated readings.
- Language, theme and units of each user (`/api/v1/preferences`), kept in the data folder and in backups.
- Scheduled encrypted backup into a mounted folder, read back after writing (`SYNWAVE_BACKUP_DIR`, off by default), and `POST /api/admin/backup/verify` to rehearse a restore. A restore from one of them on an empty server is tested.
- `GET /metrics` for Prometheus with its own read-only token (`SYNWAVE_METRICS_TOKEN_SHA256`, off by default).
- Notices of alarms by syslog over TLS (RFC 5424 and 5425), e-mail (SMTP with TLS or STARTTLS) and Telegram, beside the signed webhook; each channel off until configured, with its own queue and retries, texts in eight languages and every notice marked as simulated.
- Escalation: a critical alarm that nobody acknowledges is told again, to more people if wished (`SYNWAVE_NOTICE_ESCALATE_MINUTES`, off by default); no more than 10 notices a minute by e-mail and Telegram (`SYNWAVE_NOTICE_PER_MINUTE`).
- `GET /api/v1/notifications` (state of each channel, without addresses or secrets) and `POST /api/v1/notifications/test` (administrator). The webhook body also carries `simulated`. Tried against stand-ins on the same computer only.

### Changed

- README (eight languages): number of automated tests brought up to date.

## [0.0.5] - Live readings, history, alarms, settings and packaged contracts

- RF analyzer: the server reads SYNWAVE-RF-ANALYZER (read only) and offers it under `/api/v1/analyzer`, `/spectrum`, `/waterfall`, `/fm` and `/dab` with its own sessions and roles. Off until `SYNWAVE_ANALYZER_URL` is set; while it does not answer nothing is shown in its place. A DAB spectrum mask exceeded in two measurements in a row raises the warning `DAB_MASK_EXCEEDED`. Tried against a stand-in and against synthetic signals only, never with a receiver.
- Contracts of SYNWAVE-CORE copied, with the DAB multiplex protections.
- Write of the settings of the SYNWAVE-CORE catalog (`/api/v1/settings`, its catalog and `/rollback`): permission per setting, all or nothing, confirmation for anything that is not a live change, RF-off settings refused unless RF is confirmed off, each change in the audit with the value before and after, kept in the data folder and in backups; alarm limits are written the same way.
- Alarms from the limits of the readings: the limits, hysteresis, delays and severity of the SYNWAVE-CORE catalog (checked against its shared cases); warnings and alarms per quantity and instance with the codes of its catalog of faults, persistent and acknowledgeable; a critical one mutes.
- History of the readings, kept on disk by UTC day: `GET /api/v1/history` (one quantity, gathered with mean, minimum and maximum when long) and `GET /api/v1/history/export` (CSV). `SYNWAVE_HISTORY_INTERVAL_MS` and `SYNWAVE_HISTORY_DAYS`.
- Live readings: `GET /api/v1/telemetry` now gives one reading for each quantity of the catalog of SYNWAVE-CORE (with `instance` and `origin`, always `SIMULATED` here), in place of the three `sim.*` ones; new `/api/v1/telemetry/fm`, `/dab` and `/catalog`; the WebSocket `telemetry` message also carries `fm` and `dab`. `SYNWAVE_SIM_CARRIER=1` shows the figures of a pretend carrier; nothing is emitted. Four more simulator faults (`over_temperature`, `fan_failure`, `psu_failure`, `high_vswr`).
- Fixed: the built program carries its contracts inside, so a release package no longer depends on a `schemas` folder that it does not ship.
- The list of characters that RDS can carry is written as plain ranges; the set is the same.

### Added

- Open sessions: a user lists and closes their own, and an administrator lists all of them and ends those of another user (`GET /api/auth/sessions`, `GET /api/admin/sessions`).
- `GET /api/admin/roles`: what each role may do, as the security file leaves it, and who has it.
- The public key that verifies the signed release packages (`docs/synwave-update-key.pem`) and how to check a download (`docs/VERIFYING_DOWNLOADS.md`).

### Changed

- The project manifest and the texts of the README files (eight languages) describe what the repository does today in place of calling it a skeleton.
- README (eight languages) and architecture page: how to check a download.

### Fixed

- Restoring a backup is refused (`no_administrator`) when it would leave nobody who can manage the users: no enabled administrator in the backup and none in the security file.

## [0.0.4] - Accounts, contents, nodes and release public key

### Added

- The lists of states, codes and permissions come from the generated file of SYNWAVE-CORE (`src/shared.ts`, copied by `tools/sync_contracts.py` and checked against its digest); the server no longer writes its own, and a test fails when a source writes one of them again. The API catalogue now holds every code of the single list; the new ones are not given by any route yet.
- Programs (FM stations and DAB ensembles) with a main and a reserve stream and an emergency file (`/api/v1/programs`), content streams (`/api/v1/streams`) and network input modules that an administrator authorizes by their fingerprint (`/api/v1/input-modules`, new permission `administer`). A simulated model: no stream is opened, only the description of an emergency file is kept and nothing is played or sent to the transmitter. Kept in `inputs.json` and in backups. Contracts of SYNWAVE-CORE copied.
- Export of the audit (`GET /api/v1/audit/export`): a JSONL file with its final hash, signed with Ed25519 when `SYNWAVE_AUDIT_SIGNING_KEY_FILE` is set. Each export is written to the audit.
- The capabilities say what is present (`arm` false, modes, DAC module, carrier maxima, PA, analyzer, pair, input modules, services).
- The transmitter view carries `canonical_state` and `reason`.
- Hash chain in the audit (`prev_hash`, `hash`) and `GET /api/v1/audit/verify`, which says where a changed, removed or moved entry breaks it.
- Role `auditor`, which reads the audit and nothing else; `GET /api/v1/me` answers every role.
- Transmit condition `SIGNAL_READY` in the blockers of the transmitter view.
- Test that the error codes of the server have the HTTP status and retry rule of the single list of SYNWAVE-CORE.

### Changed

- README screenshot of the health and system answers taken again from the running server.
- README (eight languages) brought up to date from the shared sources: what is here today and the features row of the status table now say what is in the repository.
- `service` and `administrator` may acknowledge alarms. The audit is read by `administrator` and `auditor`; `engineer` no longer reads it unless the security file says so.

### Security

- Failed sign-ins with a password are also limited per address over all names (`SYNWAVE_LOGIN_FAILURES_PER_ADDRESS`, 30), so that one address trying name after name is held back. A full list of failures no longer refuses a name that is already counted.
- Confirming the one-time codes has the same limit of attempts as a password.
- An account holds at most `SYNWAVE_SESSIONS_PER_ACCOUNT` sessions (16): signing in over and over no longer ends the sessions of other accounts.
- A `/ws` channel whose session ended, or whose account was changed or removed, gets no further event (`SYNWAVE_EVENTS_RECHECK`, on). Channels closed for that no longer count as failed attempts of their address.
- At most `SYNWAVE_WS_MAX_CLIENTS` status channels (64) are open at once.
- Every answer carries `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Content-Security-Policy` and `Cache-Control: no-store` (`SYNWAVE_SECURITY_HEADERS`, on).

### Fixed

- A request for a path that cannot be read as an address, such as `//[`, is answered as any unknown path and no longer as an internal fault written to the log.

### Added

- MQTT: user, password and authority of the broker from the configuration (`SYNWAVE_MQTT_USERNAME`, `SYNWAVE_MQTT_PASSWORD`, `SYNWAVE_MQTT_CA_FILE`), with the certificate of an `mqtts://` broker always checked, and the version of the MQTT contract (`contract`, `1.0`) in the status and in the last will. The publisher stays off unless `SYNWAVE_MQTT_URL` is set and still subscribes to nothing. An unencrypted `mqtt://` link to another computer now stops the start unless `SYNWAVE_MQTT_ALLOW_PLAINTEXT=1`. Contracts of SYNWAVE-CORE copied. Tested against a stand-in broker only.
- Nodes of the unit (`GET /api/nodes`, and for an administrator `.../enrol` and `.../delete` with a confirmation): discovery, enrolment of the exact unit seen, health (online, silent, fault, replaced, conflict) and removal, kept across restarts and in backups. The nodes are simulated, and enrolling one never arms or enables anything.
- Tests with random input and a fixed seed for the radio API and the account and administration routes.
- RDS settings (`GET /api/v1/rds`, `POST /api/v1/rds/settings` and `/api/v1/rds/traffic`): PI, PS, radio text, PTY, TP/TA, alternative frequencies, clock-time and other stations, fed by the programme in force, with a traffic announcement that ends by itself and the settings text of SYNWAVE-MUX. Nothing is sent to an encoder yet and nothing has been checked on a receiver.
- Raise and clear delays for the alarms that do not protect the RF, from a file (`SYNWAVE_ALARM_DELAYS_FILE`); without it nothing waits, and critical and latched alarms never do.
- Notices of alarms raised and closed by a signed webhook (`SYNWAVE_NOTICE_WEBHOOK_URL`, off by default), with retries and the alarm `NOTIFY_CHANNEL_FAILED` after an hour of failures. The queue is in memory.

### Fixed

- Acknowledging a closed alarm no longer moves the time it was closed, and a second acknowledgement no longer replaces who saw it first.

## [0.0.3] - Users, updates, backups and server maintenance

### Added

- Programme timetable: a weekly grid and one-off events that set the service and short labels, RadioText, DLS, audio source and announcements, with a time zone and daylight saving rules, conflict checks, revisions, a preview of the coming changes and a manual override (`/api/v1/programme`). It never arms, enables or unmutes the transmitter. Kept in `programme.json` and in backups. New permission `programme` (operator, engineer) for the override; editing the timetable needs `configure`. The copy of the OpenAPI contract of SYNWAVE-CORE follows.

### Changed

- The transmitter shows the time reference in use with the time left without it (`reference`) and the "local only" lock (`local_only`; unreadable is taken as set). The start of the count outlives a restart and the durations come from a private file (`SYNWAVE_TIMING_FILE`). Events `REFERENCE_LOST` and `REFERENCE_RECOVERED`; simulator faults `reference_lost` and `local_only`. Contracts of SYNWAVE-CORE copied, with the transmit condition `REFERENCE_OK`. Simulated subsystem only.
- Program updates may be ordered by the role `service` as well as `administrator`, and the server asks for a second confirmation of an installation or a return to the previous version: the first request answers an identifier, the second repeats the order with it. Clients that sent one request have to send both.
- An installation or a return starts only with the mute confirmed and the transmitter disarmed; the view says so (`quiet`) and that the transmitter stays muted afterwards.

### Added

- Periodic search for a newer release while the GitHub way is on (`SYNWAVE_UPDATE_CHECK_HOURS`, off by default): it downloads and checks, raises `UPDATE_AVAILABLE` and installs nothing.
- Installation at a scheduled time (`at`) and its cancellation (`POST /api/admin/update/cancel`); it outlives a restart and is dropped when its time is missed by more than an hour.
- Documentation of installation, configuration, security design and testing (`docs/INSTALL.md`, `docs/CONFIGURATION.md`, `docs/SECURITY_DESIGN.md`, `docs/TESTING.md`).
- The server program for an administrator (`/api/admin/system`): information and health, the last lines of the log with secrets removed, a diagnostics document without secrets, paths or names of people, and a confirmed restart, off unless `SYNWAVE_RESTART_ENABLED=1`. Described in `docs/API.md`.
- Recovery codes for the one-time codes: ten single-use codes answered when they are switched on, kept only as digests, accepted at sign-in in place of the code under the same limit of attempts, renewable with the password (`POST /api/auth/two-factor/recovery`) and written to the audit.
- `SYNWAVE_TRUST_PROXY` (off by default): behind a proxy of this computer, failed attempts are counted by the client address it sends.
- The configuration in force, the alarms (latched faults included), the audit and the last request to mute outlive a restart when `SYNWAVE_DATA_DIR` is set. An unreadable state is kept aside and raises `STATE_NOT_RESTORED`; a failing disk raises `STATE_NOT_SAVED`.
- Encrypted backup and restore for an administrator (`/api/admin/backup`), restoring only with the mute confirmed and the transmitter disarmed.
- Users with a password and a role, managed by an administrator (`/api/admin/users`), with sessions (`/api/auth`) and optional one-time codes, off until each user switches them on. Passwords are stored as scrypt hashes and code secrets encrypted.
- Updates of the programs for an administrator, in two ways: from the newest release of the repository on GitHub (`SYNWAVE_UPDATE_GITHUB`) and from a package uploaded directly (`SYNWAVE_UPDATE_UPLOAD`). Both are off by default. Routes under `/api/admin/update`, described in `docs/API.md`; every order is in the audit.
- Nothing is accepted without an Ed25519 signature that binds component, version and SHA-256, checked with a public key set on the machine (`SYNWAVE_UPDATE_PUBLIC_KEY`); no key is in the repository. The archive may hold plain files only.
- Update agent (`dist/update-agent.mjs`): runs apart from the server, checks the package again, installs beside the version in place, restarts the service, asks whether it is well and puts the previous one back when it is not or when a run was cut. Off unless `SYNWAVE_AGENT_ENABLED=1`.
- Return to the previous version on request, and a simulator of the whole flow (`SYNWAVE_UPDATE_SIMULATE`).
- `tools/sign_package.mjs` writes the `.sha256` and `.sig` of a package with a private key kept outside the repository.

### Added

- Screenshots in the README files (`docs/screenshots`), with `tools/screenshots.py` and the `Screenshots` workflow that take them again. The data shown is simulated.

### Fixed

- A request to mute is no longer presented as done. `POST /api/v1/rf/inhibit` answers 202 and the transmitter carries `mute_request`: `REQUESTED` until three readings taken afterwards agree (FPGA mute command, inhibit circuit permit feedback, RF detector after the switch) and make it `CONFIRMED`; with no agreement before the deadline (`SYNWAVE_MUTE_CONFIRM_MS`), or with it lost later, it is `UNCONFIRMED` and a latched critical alarm is raised: `RF_MUTE_FEEDBACK_MISMATCH` when a reading contradicts the mute, `RF_MUTE_UNCONFIRMED` when readings are missing. The transmitter carries the readings in `mute_feedback`; the simulator adds the faults `mute_command_lost` and `rf_permit_stuck`. A repeated request while one is pending or unconfirmed does not move the deadline and does not let the alarm be closed. New events `MUTE_CONFIRMED` and `MUTE_UNCONFIRMED`. The copies of the contracts of SYNWAVE-CORE follow. Simulated subsystem only; nothing is sent to a transmitter yet.

### Known limitations

- The server has no link to SYNWAVE-CONTROL: a request to mute sends nothing to a transmitter, it only watches the three simulated readings. This replaces the limitation of 0.0.2 about `POST /api/v1/rf/inhibit`.

### Changed

- README (eight languages) and architecture page brought up to date from the shared sources: persistence, users and backups, the request to mute RF is told apart from a confirmed mute, and program updates from GitHub or a package are described as off by default.

## [0.0.2] - First release

### Added

- Manual package build (`package-build.yml`, started by hand): a package of the built server, with `SHA256SUMS` and a build-provenance attestation. The files are not signed and no release is published by it.
- First server on the contracts of SYNWAVE-CORE, over a simulated subsystem: state, telemetry with quality and freshness, alarms that acknowledging does not clear, events with a sequence, audit and a configuration transaction with idempotency, commit guards and readback. It never arms and no route leads to transmission.
- Roles viewer, operator, engineer, service and administrator with explicit lists of actions, tokens from a file outside the repository stored as digests, and nobody allowed in without it.
- Draft API, its own error catalogue, WebSocket messages and MQTT topics, described in `docs/API.md`.
- Copies of the schemas and conformance vectors of SYNWAVE-CORE in `schemas/`, with `tools/sync_contracts.py` and a test against editing them here.
- Settings for the security file, simulator control, sampling, freshness, deadlines, failed authentications and web origins.
- `GET /api/v1/me`: the user, the role and the permissions of the caller, with the lists of the security file applied.
- A copy of the OpenAPI contract of SYNWAVE-CORE in `schemas/synwave-server.yaml`, kept by `tools/sync_contracts.py`, and `tests/openapi.test.ts`: it fails when a route of the server is not in the contract or the other way round, when a permission, a command action or an error code differs, when a refusal is not documented, and when any route could arm or transmit.
- `Api.routeTable()` lists the routes as they are answered.
- A copy of the AsyncAPI contract of SYNWAVE-CORE in `schemas/synwave-server-async.yaml`, kept by `tools/sync_contracts.py`, and `tests/asyncapi.test.ts`: it fails when a topic, its quality of service or its retention, a message type of the WebSocket or a field of a message differs from what the server sends, and when the server would subscribe to anything.

- Configuration transactions are now checked and can be undone: a switch (`SYNWAVE_TXN_ENABLED`, on by default; off, none can be created), limits on the settings per transaction and on the transactions open at once (`SYNWAVE_TXN_MAX_SETTINGS`, `SYNWAVE_TXN_MAX_OPEN`), and an optional limits file (`SYNWAVE_TXN_LIMITS_FILE`) with a rule per setting (number range, allowed texts, boolean). Validation reports `settings_limits`; a change outside the limits is rejected with `OUT_OF_RANGE`, lists the settings that broke a rule and nothing is applied. A limits file that is missing or not understood stops the start.
- Optional revert of a failed commit (`SYNWAVE_TXN_AUTO_REVERT`, off by default): the settings in force before are put back and read back, a `CONFIG_REVERTED` event says whether it worked, and the `CONFIG_ROLLBACK_REQUIRED` alarm is raised only when the old settings cannot be read back. The transaction itself stays `ROLLBACK_REQUIRED`. Tests in `tests/transactions.test.ts` run on the simulator without a network.
- `tests/failures.test.ts`: limits of every field (identifiers, settings, base generation, ages of a command), hostile bodies and keys, the error and status of each kind of refusal, strict reading of paths and of the events query, and simple concurrency over the network (the same command sent at once happens once). No production code changed.
- `tests/transaction-gaps.test.ts`: the edges of the limits of a transaction (largest set, one more, open transactions that free a place), values that are not finite as they arrive on the wire, all or nothing on every way to fail (abort, expiry, rejection, blocked commit, readback mismatch), the generation after a completed one, and the trail in the events and in the audit. Simulator only; no production code changed.
- `tests/security-config-edges.test.ts`: the edges of the security file (lists and objects that are not, actors, digests of 63 and 65 characters, upper case, a line break, permissions that never change the defaults), of the bearer token (1 to 512 characters, spaces, tabs, a line break), of the settings read from the environment (each minimum and maximum, one outside, a fraction, not finite, a switch that is not 0 or 1, hosts, web origins), of the limits file (a final line break, a byte order mark, empty) and of the schema checker (numbers that are not finite, booleans, things that are not objects, dates). No production code changed.
- `tests/contract-edges.test.ts`: the edges of the contract functions (ages exactly at the limit and one past it, negative, null and not-a-number ages, every cell of the RF condition table, each commit guard alone, lost events never negative, transition tables closed and terminal states final), of the simulator (before the first reading, rounding of the age, a lost link, partial commit rounded down, a restore that is whole, copies not shared) and of what the server keeps in memory (the last thousand events with the snapshot edge, the last thousand audit entries, the history of closed alarms, listeners that leave, a single mute on a critical fault, digests that ignore the order of keys). No production code changed.

### Fixed

- Whole-number settings read from the environment now take plain decimal digits only (1 to 15, a range check after): `0x1F90`, `1e4`, a sign, spaces and digits of other scripts are refused instead of being read as numbers by `Number()`. Test in `tests/security-config-edges.test.ts`.

### Known limitations

- Everything is in memory: a restart forgets the configuration, the latched faults and the audit.
- The freshness limit is a value for the simulator. Nothing has run on SYNWAVE hardware.
- `POST /api/v1/rf/inhibit` only asks for the stop: it records a `STOP_REQUESTED` event and answers `ACCEPTED` with the current readings. It does not act on the subsystem, wait for it or confirm that the RF is silent; read the mute state of the transmitter for that.

### Fixed

- The limits file is read strictly in each rule: a field the rule does not know (for example `mn` for `min`) is now an error that stops the start, instead of being ignored and leaving the limit out. A rule or a setting called `__proto__` is kept as an ordinary name, a setting called like a property of every object no longer finds a rule by inheritance, and a number that is not finite (not a number, plus or minus infinity) is reported as `not a finite number` instead of passing a range. Tests in `tests/limits-strict.test.ts`.
- The `sequence` of `GET /api/v1/events` is read as plain ASCII decimal digits (1 to 15) and nothing else. Before, it was read with `Number()`, which also took hexadecimal (`0x10`), an exponent (`1e3`), a sign, spaces and a final line break; any of those, full-width or Arabic digits, and more than 15 digits now ask for a snapshot, as a number that is not understood already did. A negative sequence no longer means "everything kept". Tests in `tests/query-digits.test.ts`.

### Changed

- READMEs regenerated from the shared source.
- The name and e-mail of the author are now in the file headers and in an author section of the README in the eight languages.
- README (eight languages): SYNWAVE-UPDATER added to the related repositories.
- The project manifest now declares `evidence: simulator`, matching what the API reports: the tests inject faults through the simulated subsystem (critical fault mutes, lost link makes readings stale, faulty sensor gives no value, configuration transactions with readback). Nothing has run on SYNWAVE hardware; maturity stays scaffolding.
- The workflows use the newer pinned versions of the actions they call.

## [0.0.1]

- Repository skeleton: TypeScript server with health and information endpoints, WebSocket status, optional MQTT status (off by default); tests.
