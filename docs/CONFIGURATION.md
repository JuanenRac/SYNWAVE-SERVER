# Configuration of SYNWAVE-SERVER

The server reads the environment; it does not load a file by itself (`.env.example` is a template). A value that is not understood stops the start. Flags are `0` or `1`; numbers are plain digits inside the range.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_HOST` | `127.0.0.1` | Address to listen on. Outside this computer it also needs the next flag |
| `SYNWAVE_ALLOW_PLAINTEXT_REMOTE` | 0 | Accept plain HTTP from the network; only behind a TLS proxy |
| `SYNWAVE_PORT` | 8470 | 1 to 65535 |
| `SYNWAVE_SECURITY_FILE` | empty | Token digests and permissions; empty: nobody can sign in with a token |
| `SYNWAVE_DATA_DIR` | empty | State and users on disk; empty: in memory, no users with a password |
| `SYNWAVE_RDS_SOURCE_HOSTS` | empty | Hosts of this computer or of an internal network that the data sources of RDS may reach, separated by commas; empty: public hosts only |
| `SYNWAVE_RDS_SOURCE_DIR` | empty | The only folder the file sources of RDS read; empty: no file source |
| `SYNWAVE_CLOCK_SYNC_FILE` | empty | A file that exists while the clock is synchronised (`/run/systemd/timesync/synchronized` with systemd-timesyncd); while it is missing RDS shows no date or time. Empty: the clock is trusted |
| `SYNWAVE_SECRET_KEY_FILE` | empty | Key of the one-time code secrets; empty: `secret.key` in the data folder |
| `SYNWAVE_SESSION_TTL_MS` | 43200000 | 60000 to 604800000 |
| `SYNWAVE_AUTH_FAILURES_PER_MINUTE` | 10 | 1 to 1000: wrong tokens per address; wrong passwords and codes per address and name |
| `SYNWAVE_LOGIN_FAILURES_PER_ADDRESS` | 30 | 0 to 10000: failed sign-ins with a password per address and minute, whatever the names; 0: only the limit above |
| `SYNWAVE_SESSIONS_PER_ACCOUNT` | 16 | 0 to 1000: sessions one account holds at once, the next sign-in ends its oldest; 0: only the 1000 of all accounts |
| `SYNWAVE_SECURITY_HEADERS` | 1 | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a `Content-Security-Policy` that loads nothing and `Cache-Control: no-store` on every answer |
| `SYNWAVE_EVENTS_RECHECK` | 1 | The login of a `/ws` client is looked at again before each event |
| `SYNWAVE_WS_MAX_CLIENTS` | 64 | 0 to 10000: `/ws` channels open at once; 0: no limit |
| `SYNWAVE_TRUST_PROXY` | 0 | Count failures by `X-Forwarded-For` of a proxy of this computer |
| `SYNWAVE_ALLOWED_ORIGINS` | empty | Web origins that may open `/ws`, separated by commas |
| `SYNWAVE_AUDIT_KEPT` | 1000 | Audit entries kept in memory, in `state.json` and in backups, 100 to 10000; without a data folder, all there is |
| `SYNWAVE_AUDIT_RETENTION_DAYS` | 365 | Days a line of the audit stays in the database of the data folder, 0 to 3650; 0: never removed |
| `SYNWAVE_AUDIT_SIGNING_KEY_FILE` | empty | Ed25519 private key (PEM), kept outside the repository, that signs audit exports. Empty: not signed; a wrong file stops the start |
| `SYNWAVE_COMMAND_MAX_AGE_MS` | 60000 | A command further from the server's time is refused; 1000 to 600000 |
| `SYNWAVE_RESTART_ENABLED` | 0 | Lets an administrator restart the server; needs a service manager that starts it again (on in the installation of SYNWAVE-OS) |
| `SYNWAVE_MQTT_URL` | empty | Empty: no broker. `mqtts://` encrypts the link; `mqtt://` to another computer needs the switch below |
| `SYNWAVE_MQTT_USERNAME` | empty | User of the broker |
| `SYNWAVE_MQTT_PASSWORD` | empty | Password of the broker; needs a user |
| `SYNWAVE_MQTT_CA_FILE` | empty | PEM file of the authority trusted for an `mqtts://` broker, and the only one; a file that cannot be used stops the start |
| `SYNWAVE_MQTT_ALLOW_PLAINTEXT` | 0 | Lets `mqtt://` reach a broker on another computer |
| `SYNWAVE_SAMPLE_PERIOD_MS` | 1000 | Simulator reading period, 100 to 60000 |
| `SYNWAVE_FRESHNESS_MS` | 3000 | Older readings are STALE; not shorter than the sample period. A simulator value |
| `SYNWAVE_MUTE_CONFIRM_MS` | 3000 or twice the sample period | Time to confirm a mute before the alarm. A simulator value |
| `SYNWAVE_BACKEND` | `simulator` | `supervisor`: the RF state and the mute readings are those of the supervisor of SYNWAVE-CONTROL, and a request to mute is sent to it. The other figures stay simulated |
| `SYNWAVE_SUPERVISOR_SOCKET` | empty | Local socket of the supervisor; needed with `supervisor`. The user of the server needs write access to it |
| `SYNWAVE_ARM_ENABLED` | `0` | `1` accepts arm and activate, towards the simulated supervisor of SYNWAVE-CONTROL only (needs `SYNWAVE_BACKEND=supervisor`). Nothing is transmitted. Stop and mute work either way |
| `SYNWAVE_REQUIRE_CEILING` | `1` | Arming is refused (`INVALID_STATE`, reason `no_level_ceiling`) while no ceiling of the output level is in force or it cannot be read. `0` switches this off; the supervisor of SYNWAVE-CONTROL has its own switch (`--no-require-ceiling`). |
| `SYNWAVE_SIMULATOR_CONTROL` | 0 | Lets a permitted user inject faults |
| `SYNWAVE_EWS` | 0 | `1` switches the emergency warning on: a person may then launch it ([API](API.md)) |
| `SYNWAVE_EWS_AUDIO` | 0 | `1` puts the emergency file of each programme on during a warning |
| `SYNWAVE_EWS_TEXT` | `EMERGENCY WARNING` | RDS radio text of a warning, at most 64 characters |
| `SYNWAVE_EWS_MINUTES` | 30 | Longest time of a warning, 1 to 240 minutes |
| `SYNWAVE_EWS_FILE` | empty | The `ews_file` of SYNWAVE-BROADCAST: the server writes `on` with the message, or `off`. Empty: no file |
| `SYNWAVE_EWS_AREA` | empty | Name of the area of a warning, at most 32 characters, added to its text |
| `SYNWAVE_EWS_RESUME` | 0 | `1` keeps a warning in force through a restart of the server, until its own end time |
| `SYNWAVE_BROADCASTD_STATUS_FILE` | empty | The `status_file` of `synwave-broadcastd`, shown as `supervision` of `GET /api/broadcast`. Empty: off |
| `SYNWAVE_MUX_CONTROL` | 0 | `1` switches the remote control of the multiplexer on ([API](API.md)) |
| `SYNWAVE_MUX_CONTROL_ADDRESS`, `_2` to `_4` | empty | `control_listen` of the multiplexer of that channel, on this computer (`127.0.0.1:9400`) |
| `SYNWAVE_MUX_CONTROL_TOKEN_FILE`, `_2` to `_4` | empty | File with its `control_token` |
| `SYNWAVE_BROADCAST_STATUS_FILE` | empty | The `status_file` of SYNWAVE-BROADCAST (`synwave-fm`), shown at `GET /api/broadcast` ([API](API.md)). Empty: off |
| `SYNWAVE_PANEL_PIN` | 0 | Lets users sign in on the screen of the equipment with a PIN ([API](API.md)) |
| `SYNWAVE_PANEL_SESSION_S` | 300 | Time without anybody at the screen after which such a session ends, 60 to 1800 s (1 to 30 minutes) |
| `SYNWAVE_PANEL_ARM` | 0 | `1` lets a PIN session arm and activate, for the roles that may (needs `SYNWAVE_PANEL_PIN=1`; arming itself still needs `SYNWAVE_ARM_ENABLED=1`) |
| `SYNWAVE_HISTORY_INTERVAL_MS` | 10000 | How often a line of the history of the readings is kept |
| `SYNWAVE_HISTORY_DAYS` | 1 | Days of history kept in the data folder (1: 24 hours). An installation that already holds more days keeps 30 until the setting is written |
| `SYNWAVE_SIM_CARRIER` | 0 | Shows the figures of a pretend carrier in the simulated readings; nothing is emitted |
| `SYNWAVE_TXN_ENABLED` | 1 | Configuration transactions |
| `SYNWAVE_TXN_TTL_MS` | 60000 | Time to commit, 1000 to 3600000 |
| `SYNWAVE_TXN_MAX_SETTINGS` | 64 | 1 to 64 |
| `SYNWAVE_TXN_MAX_OPEN` | 8 | 1 to 1000 |
| `SYNWAVE_TXN_AUTO_REVERT` | 0 | Put the old settings back after a failed commit |
| `SYNWAVE_TXN_LIMITS_FILE` | empty | Rules of the settings; a missing or wrong file stops the start |
| `SYNWAVE_TIMING_FILE` | empty | Private file with the times without a time reference (fields of `timing.py` of SYNWAVE-CORE). Empty: no time is left; a missing or wrong file stops the start |
| `SYNWAVE_TIME_HOLDOVER_S` | 86400 | Seconds `GET /api/v1/clock` calls the time of day `HOLDOVER` without a reference; after that `UNSYNCED` (0 to 604800) |
| `SYNWAVE_ALARM_DELAYS_FILE` | empty | How long some alarms wait; empty: none waits; a missing or wrong file stops the start |
| `SYNWAVE_NOTICE_WEBHOOK_URL` | empty | Signed webhook for alarms; empty: no notice |
| `SYNWAVE_NOTICE_KEY_FILE` | empty | File with the signing key (16 characters or more); needed with an address |
| `SYNWAVE_NOTICE_MIN_SEVERITY` | `ERROR` | Least severity told by webhook, e-mail and Telegram; syslog gets every alarm |

The other channels and their variables are under [Notices](#notices).

## Settings from a client

An administrator changes part of this configuration from a client ([API](API.md#server-settings)). What is saved goes to `server-settings.json` of the data folder, replaced whole, and wins over the environment, which wins over the factory value. Without a data folder everything is read only. A saved file that cannot be used never stops the server: it starts with the environment alone.

| Key | Variable | Applies |
|---|---|---|
| `session.duration_s` (300 to 604800 s, factory 43200) | `SYNWAVE_SESSION_TTL_MS` (in ms) | at once, to new sessions |
| `panel.session_s` | `SYNWAVE_PANEL_SESSION_S` | at once |
| `session.per_account` | `SYNWAVE_SESSIONS_PER_ACCOUNT` | at once |
| `network.ws_max_clients`, `network.level_streams` | `SYNWAVE_WS_MAX_CLIENTS`, `SYNWAVE_LEVEL_STREAMS` | at once |
| `updates.check_hours`, `updates.max_mb` | `SYNWAVE_UPDATE_CHECK_HOURS`, `SYNWAVE_UPDATE_MAX_MB` | at once (the update agent keeps its own limit) |
| `system.backup_hours`, `system.backup_keep` | `SYNWAVE_BACKUP_HOURS`, `SYNWAVE_BACKUP_KEEP` | at once |
| `system.transactions`, `system.transaction_ttl_ms`, `system.transaction_max_open`, `system.transaction_auto_revert` | `SYNWAVE_TXN_*` | at once |
| `stations.orders_per_minute` | `SYNWAVE_STATION_ORDERS_PER_MINUTE` | after a restart |
| `analyzer.poll_ms`, `analyzer.timeout_ms`, `analyzer.dab_mask` | `SYNWAVE_ANALYZER_*` | after a restart |
| `notices.name`, `notices.language`, `notices.min_severity`, `notices.escalate_minutes`, `notices.escalate_times`, `notices.per_minute` | `SYNWAVE_NOTICE_*` | after a restart |
| `system.history_interval_ms` | `SYNWAVE_HISTORY_INTERVAL_MS` | after a restart |
| `updates.upload`, `updates.github` | `SYNWAVE_UPDATE_UPLOAD`, `SYNWAVE_UPDATE_GITHUB` | at once (installing also needs the update agent of the machine) |
| `panel.pin` | `SYNWAVE_PANEL_PIN` | at once |
| `ews.enabled`, `ews.audio`, `ews.text`, `ews.area`, `ews.resume`, `ews.max_minutes` | `SYNWAVE_EWS`, `SYNWAVE_EWS_AUDIO`, `SYNWAVE_EWS_TEXT`, `SYNWAVE_EWS_AREA`, `SYNWAVE_EWS_RESUME`, `SYNWAVE_EWS_MINUTES` | at once |
| `stations.mux_control` | `SYNWAVE_MUX_CONTROL` | at once |
| `continuity.enabled` | `SYNWAVE_CONTINUITY` | at once |
| `recorder.enabled`, `recorder.mark_alarms` | `SYNWAVE_RECORDER`, `SYNWAVE_RECORDER_MARK_ALARMS` | at once |
| `security.auth_failures_per_minute`, `security.login_failures_per_address` | `SYNWAVE_AUTH_FAILURES_PER_MINUTE`, `SYNWAVE_LOGIN_FAILURES_PER_ADDRESS` | at once |
| `system.audit_retention_days` (0: never removed) | `SYNWAVE_AUDIT_RETENTION_DAYS` | at once, at the next daily cut |
| `stations.url` (plain HTTP on this computer) | `SYNWAVE_STATIONS_URL` | at once |
| `analyzer.url` | `SYNWAVE_ANALYZER_URL` | after a restart |
| `mqtt.broker` (`mqtt`, `mqtts`, `ws` or `wss`, without user or password) | `SYNWAVE_MQTT_URL` | after a restart |
| `notices.webhook_url`, `notices.syslog_host`, `notices.smtp_host`, `notices.email_to`, `notices.telegram_chats` | `SYNWAVE_NOTICE_*` | after a restart |

An address is checked like the variable it stands for: a channel also needs what goes with it (key file, sender, token), which is given where the server is installed. Where a password or token is set (analyzer, broker, mail), an address from a client can only stay on the computer the environment names, or come to this one.

The rest is shown and not changed from a client: changing roles, the token and address of the other unit, the folder of the black box, the address and port, the allowed origins and the proxy, arming from the screen, the reception address, the backend, arming, the output ceiling, the simulator and the restart. They are set where the server is installed. No password, token, key or path of one is ever answered or saved by a client.

## Roles, continuity, recorder and black box

All off as shipped. What each does is in [API](API.md).

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_ROLES_EDIT` | 0 | an administrator may change the roles of each action |
| `SYNWAVE_ROLES_EDIT_AIR` | 0 | also those of `arm`, `transmit` and `level_ceiling` |
| `SYNWAVE_FACTORY_MODE` | 0 | the factory may fix the [equipment profile](API.md#equipment-profile-apiv1equipment); it also needs the permission `factory` |
| `SYNWAVE_CONTINUITY` | 0 | shows the offers of the supervisor after a mains cut or as the reserve |
| `SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256` | empty | digest of the token the other unit brings |
| `SYNWAVE_CONTINUITY_PEER_URL`, `_PEER_TOKEN_FILE`, `_PEER_PERIOD_MS` | empty, empty, 2000 | where this unit sends its report |
| `SYNWAVE_RECORDER`, `_ADDRESS`, `_DIR`, `_MARK_ALARMS` | 0, empty, empty, 0 | the recorder of SYNWAVE-MEDIA on this computer |
| `SYNWAVE_BLACKBOX_DIR` | empty | folder of the captures of the black box |

## The screen over USB

The program `hmi-bridge` reads the variables `SYNWAVE_HMI_*`, all off as shipped: see [HMI_USB](HMI_USB.md).

## Restart and analyzer service

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_RESTART_ENABLED` | 0 | 1 lets an administrator restart the server; a service manager has to start it again. The installation of SYNWAVE-OS sets 1 |
| `SYNWAVE_CONTROL_DIR` | empty | Folder where the request to switch the analyzer service is left; empty: that order is not offered. The installation of SYNWAVE-OS sets it |
| `SYNWAVE_CONTROL_STATE_DIR` | `/var/lib/synwave-control` | Where the machine writes how the last request ended |
| `SYNWAVE_ANALYZER_DIR` | `/opt/synwave/analyzer` | The program of the analyzer; without it the order is refused |
| `SYNWAVE_ANALYZER_OFF_FILE` | `/etc/synwave/analyzer.off` | There while the analyzer is chosen off |

## RF analyzer

Off unless `SYNWAVE_ANALYZER_URL` is set. Read, and tuned (frequency, width, gain): reception only.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_ANALYZER_URL` | empty | Address of SYNWAVE-RF-ANALYZER, such as `http://127.0.0.1:8095` |
| `SYNWAVE_ANALYZER_TOKEN_FILE` | empty | File with the token whose SHA-256 the analyzer holds as `token_sha256` (16 to 512 characters) |
| `SYNWAVE_ANALYZER_POLL_MS` | 500 | How often it is asked (500 to 60000) |
| `SYNWAVE_ANALYZER_TIMEOUT_MS` | 5000 | Longest wait for one answer |
| `SYNWAVE_ANALYZER_DAB_MASK` | `other_cases` | Mask the alarm follows: `other_cases` or the stricter `critical_area` |
| `SYNWAVE_ANALYZER_ALLOW_PLAINTEXT` | 0 | 1 allows `http://` to another computer; the token then crosses the network in clear text |

## DAB chain service

Off unless `SYNWAVE_DAB_CHAIN_FILE` is set. The server reads the statistics file of `synwave_chain.py` (SYNWAVE-MUX) on the same computer, which is software and says `SIMULATED`.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_DAB_CHAIN_FILE` | empty | The statistics file, such as `/run/synwave-chain/statistics.json` |
| `SYNWAVE_DAB_CHAIN_STALE_MS` | 5000 | Older than this it is unknown (1000 to 180000); keep it above the `statistics_interval_ms` of the service |
| `SYNWAVE_DAB_APPLY_FILE` | empty | Where a multiplex applied from a client is handed to the service: its `apply_file`, such as `/var/lib/synwave-apply/request.json`. Empty: the server writes nothing. It also carries the audio sources chosen from a client, which the chain service checks (switch `sources`, see [API.md](API.md)) |
| `SYNWAVE_DAB_CHAIN_FILE_2`, `_3`, `_4` | empty | The statistics file of the chain service of multiplex 2, 3 or 4, such as `/run/synwave-chain-2/statistics.json`. Up to four multiplexes run at once, each with a service of its own; no two may name the same file |
| `SYNWAVE_DAB_APPLY_FILE_2`, `_3`, `_4` | empty | As `SYNWAVE_DAB_APPLY_FILE`, for multiplex 2, 3 or 4 |

To apply multiplex configurations, make a folder that the user of the server owns and the user of the service can read (mode 0755), name the same file here and in `apply_file` of the chain settings, and give the folder to nobody else: whoever writes there changes the multiplex.

## Screens: levels, multiplex status, reception and pairing

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_LEVEL_STREAMS` | 16 | Level streams open at once; 0: no stream |
| `SYNWAVE_SERVICE_UNITS` | `synwave-server`, `synwave-stations` and `synwave-chain` | Units (`name.service`, separated by commas) whose processor and memory are shown; `none`: none |
| `SYNWAVE_OUTPUT_FILES` | empty | ETI and EDI files to watch besides those the station service names, by their whole path |
| `SYNWAVE_RECEPTION_URL` | empty | The reception page of SYNWAVE-TOOLS on this computer, such as `http://127.0.0.1:8080`; empty: off |
| `SYNWAVE_RECEPTION_PASSWORD_FILE` | empty | File with the password of that page |
| `SYNWAVE_PAIRING`, `SYNWAVE_DISCOVERY` | 0, 1 | What is in place until an administrator chooses; `SYNWAVE_DISCOVERY=0` keeps the server from answering |
| `SYNWAVE_DISCOVERY_PORT` | 18546 | UDP port of discovery; a firewall has to let it in |
| `SYNWAVE_PUBLIC_PORT` | 443 | The HTTPS port the apps connect to |
| `SYNWAVE_CERT_FILE` | empty | Public certificate of that port; its fingerprint goes in the QR and in the discovery answer |

## Alarm delays

The file is a JSON object from alarm code to `raise_ms` (how long the cause has to last before the alarm is raised) and `clear_ms` (how long it has to be gone before it is closed), whole milliseconds from 0 to 3600000. Only `SIM_SENSOR_FAULT`, `TELEMETRY_STALE`, `STATE_NOT_SAVED` and `NOTIFY_CHANNEL_FAILED` may be named: the critical and the latched alarms never wait. The times are looked at at each reading (`SYNWAVE_SAMPLE_PERIOD_MS`), and a delay that was running starts again after a restart. No figure is given here: choose them from what is measured.

```json
{ "TELEMETRY_STALE": { "raise_ms": 5000, "clear_ms": 10000 } }
```

## Notices

Alarms can be told by a signed webhook, syslog, e-mail and Telegram. **Every channel is off until its address is given**, and each has its own queue. Each alarm is told when it is raised and, if its start was told, when it is closed. Every notice says that the data is simulated. No order can arrive this way, and nothing waits for a notice to muffle or stop the RF.

A failed notice is tried again after 10 s, 30 s, 1, 5 and 15 minutes and then every hour, for 7 days. After an hour of failures the alarm `NOTIFY_CHANNEL_FAILED` is raised. A queue holds 100 notices in memory, the least severe going first when full, and the next notice that arrives says how many were omitted: what waits is lost on a restart, and an alarm already active at start is not told again. The console only keeps the channel and a status, never an address, a secret or what the other end said.

Secrets are given in an environment variable or in a file named by the variable with `_FILE`, never both.

### Webhook

A `POST` with a JSON body (`kind` `raised`, `cleared`, `escalated` or `test`, `event_id`, `alarm_id`, `code`, `severity`, `started_at`, `at`, `simulated`, `sent_at`, and `omitted` when notices were lost) and the header `X-Synwave-Signature: sha256=<HMAC-SHA-256 of the body with the key, in hexadecimal>`. The address (`SYNWAVE_NOTICE_WEBHOOK_URL`) must be `https`, or `http` to this computer; redirections are not followed. An answer 4xx other than 408 and 429 drops the notice.

### Syslog

One message of RFC 5424 for each alarm, of any severity, over TLS with the length in front (RFC 5425). The protocol has no answer. The structured data uses the enterprise number kept for examples (32473), as the project has none of its own.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_NOTICE_SYSLOG_HOST` | empty | Server; empty: off |
| `SYNWAVE_NOTICE_SYSLOG_PORT` | 6514 | |
| `SYNWAVE_NOTICE_SYSLOG_SECURITY` | `tls` | `none` only towards this computer |
| `SYNWAVE_NOTICE_SYSLOG_CA_FILE` | empty | Authority of the installation; empty: those of the system |

### E-mail

One plain text message for each notice, to everybody in one go.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_NOTICE_SMTP_HOST` | empty | Mail server; empty: off |
| `SYNWAVE_NOTICE_SMTP_SECURITY` | `tls` | `tls`, `starttls`, or `none` only towards this computer |
| `SYNWAVE_NOTICE_SMTP_PORT` | 465 or 587 | 465 with `tls`, else 587 |
| `SYNWAVE_NOTICE_SMTP_CA_FILE` | empty | Authority of the installation; empty: those of the system |
| `SYNWAVE_NOTICE_SMTP_USERNAME` | empty | With the password, or neither |
| `SYNWAVE_NOTICE_SMTP_PASSWORD`, `_FILE` | empty | |
| `SYNWAVE_NOTICE_SMTP_FROM` | empty | Sender; needed |
| `SYNWAVE_NOTICE_SMTP_TO` | empty | Up to 10 addresses separated by commas; needed |
| `SYNWAVE_NOTICE_SMTP_ESCALATE_TO` | empty | Told as well when an alarm is escalated |

### Telegram

The bot of the owner of the unit, which only sends. The text passes through a third party: unit, alarm, severity and times, with no reading and no address.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_NOTICE_TELEGRAM_CHAT_ID` | empty | Up to 10 chats separated by commas; empty: off |
| `SYNWAVE_NOTICE_TELEGRAM_TOKEN`, `_FILE` | empty | Token of the bot; needed |
| `SYNWAVE_NOTICE_TELEGRAM_ESCALATE_CHAT_ID` | empty | Told as well when an alarm is escalated |
| `SYNWAVE_NOTICE_TELEGRAM_API_URL` | `https://api.telegram.org` | `https`, or `http` to this computer |

### Texts, limit and escalation

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_NOTICE_LANGUAGE` | `en` | `en`, `es`, `de`, `fr`, `it`, `ja`, `zh` or `pt`, for e-mail and Telegram |
| `SYNWAVE_NOTICE_NAME` | `SYNWAVE` | How the unit is called in a notice |
| `SYNWAVE_NOTICE_PER_MINUTE` | 10 | Most notices a minute by e-mail and by Telegram, the rest waits; 0: no limit |
| `SYNWAVE_NOTICE_ESCALATE_MINUTES` | 0 | A `CRITICAL` alarm that nobody acknowledges is told again after this time, by every channel but syslog; 0: never |
| `SYNWAVE_NOTICE_ESCALATE_TIMES` | 3 | Most times one alarm is told again |

## Scheduled backup and metrics

All off by default.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_BACKUP_DIR` | empty | Folder that already exists, such as a mounted disk; empty: no scheduled backup |
| `SYNWAVE_BACKUP_PASSPHRASE_FILE` | empty | File with the passphrase (12 characters or more); needed with the folder. Readable by the account of the server only, and kept apart from the backups |
| `SYNWAVE_BACKUP_HOURS` | 24 | Hours between backups (1 to 720) |
| `SYNWAVE_BACKUP_KEEP` | 7 | Backups kept in the folder (1 to 365) |
| `SYNWAVE_METRICS_TOKEN_SHA256` | empty | SHA-256, in hexadecimal, of the token that may read `/metrics`; empty: no route |

## Updates

All off by default.

| Variable | Read by | Meaning |
|---|---|---|
| `SYNWAVE_UPDATE_UPLOAD`, `SYNWAVE_UPDATE_GITHUB` | server | The two ways of bringing a package |
| `SYNWAVE_UPDATE_CHECK_HOURS` | server | Hours between searches for a newer release (0: only when asked) |
| `SYNWAVE_UPDATE_SIMULATE` | server | Plays the installation in memory |
| `SYNWAVE_UPDATE_DIR`, `SYNWAVE_UPDATE_STATE_DIR` | server, agent | Where the package waits and where the agent reports |
| `SYNWAVE_UPDATE_PUBLIC_KEY` | server, agent | Public Ed25519 key, 64 hexadecimal digits; empty: no package is accepted |
| `SYNWAVE_UPDATE_MAX_MB` | server, agent | Largest package (50; the server accepts 1 to 200) |
| `SYNWAVE_AGENT_ENABLED` | agent | The agent installs nothing without it |
| `SYNWAVE_AGENT_ALLOW_DOWNGRADE` | agent | Accept an older version |
| `SYNWAVE_UPDATE_PREFIX` | agent | Where the programs live (`/opt/synwave`) |
| `SYNWAVE_AGENT_HEALTH_URL` | agent | Health address asked after a restart |

## DAB+ streaming stations

Off unless both are set. The server passes the list, the orders and the audio of the station service of SYNWAVE-MUX (`synwave_stations.py`) on the same computer. Nothing is transmitted.

| Variable | Default | Meaning |
|---|---|---|
| `SYNWAVE_STATION_ORDERS_PER_MINUTE` | `60` | station orders one address may send per minute, 1 to 1000 |
| `SYNWAVE_STATIONS_URL` | empty | `http://127.0.0.1:8480`; only an address of this computer |
| `SYNWAVE_STATIONS_TOKEN_FILE` | empty | The file with the key of the service |
