# SYNWAVE-SERVER API

**Draft.** Routes, roles, error codes and message topics may still change. The server works on a simulated subsystem: nothing has run on SYNWAVE hardware.

Nothing is ever transmitted. Arming and activating exist only towards the simulated supervisor and are off by default (see [Arm, activate and stop](#arm-activate-and-stop)). A completed configuration transaction changes parameters only and never arms.

Configuration transactions are set in the environment (see `.env.example`): `SYNWAVE_TXN_ENABLED` switches them, `SYNWAVE_TXN_MAX_SETTINGS` and `SYNWAVE_TXN_MAX_OPEN` limit them, `SYNWAVE_TXN_LIMITS_FILE` names a JSON file with a rule for each setting that validation checks, and `SYNWAVE_TXN_AUTO_REVERT` puts the old settings back after a failed commit.

## Clock of the screens

`GET /api/v1/time` answers `synced`, `source` (`internet`, `system` or null), `utc_ms`, `computer_utc_ms`,
`computer_synced`, `zone`,
`zone_chosen` ("" is the zone of the computer), `machine_zone`, `offset_minutes`, `internet` and `ntp_server`.
`GET /api/v1/time/zones` lists the IANA zones. `POST /api/v1/time`, a command with `action` `time.write` and `target` `time`
(permission `programme`), takes `zone`, `internet` and `ntp_server` in its parameters; they are kept in
`SYNWAVE_DATA_DIR`. The server never sets the clock of the computer: the internet time is an SNTP query used for this
answer only, and a system clock counts as right only where systemd-timesyncd says so.

The source is chosen with `internet`. On (internet time), `utc_ms` is null while neither the query nor the system can be
trusted. Off (computer time), `utc_ms` is the clock of the computer as it is, on any system and without internet, and
`synced` says whether the system has synchronised it.

## Contract

The routes, schemas, error catalogue and safety rules are described in OpenAPI in SYNWAVE-CORE (`openapi/synwave-server.yaml`), which is the reference. `schemas/synwave-server.yaml` is a copy made by `tools/sync_contracts.py`, and `tests/openapi.test.ts` fails when a route of the server is not in it, when a route of it is not answered, or when a permission, a command action or an error code differs.

The WebSocket `/ws` and the MQTT topics are described in AsyncAPI in `openapi/synwave-server-async.yaml` of SYNWAVE-CORE, copied to `schemas/synwave-server-async.yaml`; `tests/asyncapi.test.ts` fails when a topic, its quality of service or retention, a message type or a field of a message differs from what the server sends.

## Users

There is no built-in user or password. `SYNWAVE_SECURITY_FILE` names a JSON file, kept outside the repository, with one entry for each token:

```json
{
  "tokens": [
    { "actor": "maria", "role": "operator", "token_sha256": "<SHA-256 of the token, in lower-case hexadecimal>" }
  ]
}
```

A token is a long random value; only its digest is stored. To make one and its digest:

```bash
node -e "const c=require('node:crypto');const t=c.randomBytes(32).toString('base64url');console.log(t, c.createHash('sha256').update(t).digest('hex'))"
```

Requests carry it as `Authorization: Bearer <token>`. The file is read at start. After `SYNWAVE_AUTH_FAILURES_PER_MINUTE` wrong tokens an address is held back for a
minute, except for a request to mute that brings a good token.

Sign-ins with a password are limited for each address and name, and for each address over all names (`SYNWAVE_LOGIN_FAILURES_PER_ADDRESS`); confirming the
one-time codes has the same limit as a password. An account holds at most `SYNWAVE_SESSIONS_PER_ACCOUNT` sessions.

Behind a TLS proxy of this computer every client has the address of the proxy. With `SYNWAVE_TRUST_PROXY=1` the server counts by the one address in `X-Forwarded-For`, only on connections from this computer; the proxy must set that header itself and drop the one a client sends.

## Roles

Each action has its own list; no role inherits from another. The key `permissions` of the security file replaces the list of an action.

| Action | viewer | operator | engineer | service | administrator | auditor |
|---|---|---|---|---|---|---|
| `read` | yes | yes | yes | yes | yes | no |
| `acknowledge` | no | yes | yes | yes | yes | no |
| `configure` | no | no | yes | no | no | no |
| `inhibit` | no | yes | yes | yes | yes | no |
| `clear_fault` | no | no | no | yes | yes | no |
| `audit` | no | no | no | no | yes | yes |
| `simulate` | no | no | yes | yes | no | no |
| `programme` | no | yes | yes | no | yes | no |
| `administer` | no | no | no | no | yes | no |
| `arm` | no | yes | no | no | no | no |
| `transmit` | no | yes | no | no | no | no |

`GET /api/v1/me` answers every role. The `auditor` only reads the audit: the status channels and the other routes are closed to it.

### Changing the roles from a client

Off as shipped: `SYNWAVE_ROLES_EDIT=1` and a data folder. It changes which of the six roles may do each action; it adds no role.

`GET /api/admin/roles` (administrator) also answers `editable`, `air_editable`, `locked` (the actions no client can change now), `changed` (those that differ from the security file) and `security_file` (its lists).

`POST /api/admin/roles` (administrator) takes `{"confirm": true, "permissions": {"configure": ["engineer", "operator"]}}`: the whole list of each action named, or `null` to go back to the security file. All of it is taken or nothing, it holds at once for every session and it is written to the audit, one line (`role.permission`) for each action with the list before and after. Refusals carry `details.reason`: `feature_off`, `no_data_folder`, `unknown_action`, `unknown_role`, and

| `reason` | Rule |
|---|---|
| `fixed` | who may `administer` never changes |
| `air_locked` | `arm`, `transmit` and `level_ceiling` also need `SYNWAVE_ROLES_EDIT_AIR=1` |
| `mute_cannot_be_taken` | `inhibit` may be given to more roles, never taken from one the security file gives it to |
| `administrator_must_read` | the administrator keeps `read` |

The changed lists are kept in `roles.json` of the data folder and in the backups. They stay in force when the switch is turned off again, so that turning it off never gives back a permission that was taken. A restore takes them under the same switches and names what it left out in `settings_left_out` (`roles.<action>`).

## After a mains cut and the reserve unit (`/api/continuity`)

Off as shipped (`continuity.enabled`, `SYNWAVE_CONTINUITY=1`) and only with `SYNWAVE_BACKEND=supervisor`. The offer is made by the supervisor of SYNWAVE-CONTROL (`docs/CONTINUITY.md` there, with its own settings file, everything off). This server shows it; **no route here arms, activates or mutes**. A person takes an offer with the usual `arm-request` and `activate-request`. Simulation only.

`GET /api/continuity` (permission `read`): `enabled`, `available`, `link` (`off`, `unknown` without a fresh answer, `ok`), `resume` and `standby` (`state`: `off`, `not_applicable`, `refused`, `waiting`, `offered`, `taken`; `reason`: a short English text), `was_on_air_at_cut`, `peer_alarm` (`""`, `PEER_LOST`, `PEER_FAILED`), `take` (`orders`, `arm_enabled`), `peer` (`receives`, `sends`, `sent_ok`, `last_report_at`) and `simulated`. Figures are null without a fresh answer.

Events: `RESUME_OFFERED` (`reason`, `take`), `RESUME_OFFER_ENDED` (`state`, `reason`), `STANDBY_OFFERED`, `STANDBY_OFFER_ENDED`, `PEER_ALARM` and `PEER_ALARM_CLEARED` (`alarm`). A client offers the button only while `state` is `offered`, asks for confirmation and sends the two orders.

`POST /api/continuity/peer` takes the report of the other unit, with the token whose SHA-256 is `SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256` (without it there is no such route; the token opens nothing else): `on_air`, `failed`, `muted`, `local_only` (booleans) and `config_revision`, every one and nothing else. It goes to the supervisor and orders nothing. The audit gets a line (`continuity.peer`) when what the other unit says changes. With `SYNWAVE_CONTINUITY_PEER_URL` and `SYNWAVE_CONTINUITY_PEER_TOKEN_FILE` this unit sends its own every `SYNWAVE_CONTINUITY_PEER_PERIOD_MS` (2000), over `https` unless it is this computer, and nothing while it cannot read its own state whole. The supervisor counts the other unit as lost after its `peer_timeout_s`.

## Recorder of what goes on the air (`/api/recorder`)

`synwave-recordd` of SYNWAVE-MEDIA records on its own, as its settings file says. Off here as shipped (`recorder.enabled`, `SYNWAVE_RECORDER=1`), with `SYNWAVE_RECORDER_ADDRESS` (its `api_listen`, this computer only) and, to hand over files, `SYNWAVE_RECORDER_DIR` (its `directory`, readable by the server). This server does not start, stop or configure the recorder.

| Route | Who | Content |
|---|---|---|
| `GET /api/recorder` | `read` | `enabled`, `link` (`off`, `ok`, `unreachable`), `downloads`, `mark_alarms`, `marks_lost`, `bytes`, `dropped_bytes`, `errors`, `stopped_no_space`, `marks`, `audio_codec`, `audio_fallback` |
| `GET /api/recorder/list?from_ms=&to_ms=&stream=` | `read` | `items` (`file`, `stream`, `start_ms`, `end_ms`, `bytes`, `complete`, `marked`), at most 200, and `next_from_ms` |
| `GET /api/recorder/marks?from_ms=&to_ms=` | `read` | `items` (`t_ms`, `source`, `text`) and `next_from_ms` |
| `POST /api/recorder/mark` | `acknowledge` | `text` (1 to 80; quotes and backslashes become spaces), `t_ms` |
| `POST /api/recorder/export` | `configure` or `administer` | `confirm` true, `name`, `from_ms`, `to_ms`, `stream`; the answer names the `folder`, with its `manifest.json` |
| `GET /api/recorder/file?name=<file>` | `configure`, `administer` or `audit` | one `file` of the list, or `export/<name>/<file>`; ranges are answered |

Times are Unix milliseconds. Refusals: `feature_off`, `not_answering`, `recorder_refused` (with `detail`), `confirmation_required`. Orders and downloads are written to the audit. With `recorder.mark_alarms` the server adds a mark for each alarm of severity ERROR or CRITICAL and for the start and end of an emergency warning.

## Black box (`/api/blackbox`)

The captures the supervisor writes at a fault. Off as shipped: `SYNWAVE_BLACKBOX_DIR` names its folder (`blackbox/` of its state folder). The server never writes or removes a capture.

| Route | Who | Content |
|---|---|---|
| `GET /api/blackbox` | `read` | `enabled`, `readable`, `captures` (newest first, at most 200: `id`, `cause`, `fault_ms`, `complete`, `simulated`, `bytes`, `written_at`, `kept`) and `supervisor` (`last`, `capturing`, `write_errors`, or null) |
| `GET /api/blackbox/{id}` | `read` | the file, one JSON object a line |
| `POST /api/blackbox/{id}/keep` | `acknowledge` | `keep` true or false; needs a folder the server can write (`not_writable` otherwise) |

`fault_ms` is the clock of the supervisor, not the time of day; show `written_at` for that. A new capture is announced with `BLACKBOX_CAPTURED` (`id`).

## Audit chain

Each entry carries `prev_hash`, the hash of the entry before, and `hash`, the SHA-256 of `prev_hash` followed by the entry without its hash as JSON with sorted keys and no spaces. With a data folder every entry is written to the database (`synwave.db`) as it happens and stays there for `SYNWAVE_AUDIT_RETENTION_DAYS`; `GET /api/v1/audit/events` answers the newest `SYNWAVE_AUDIT_KEPT` of them. `GET /api/v1/audit/verify` walks the whole trail and says where the chain breaks (`broken_at`, counted from the oldest line kept), a removed first line included; it repairs nothing and stops nothing. Once a day the lines older than their time are removed, never the newest `SYNWAVE_AUDIT_KEPT`, and an `audit.cut` line says how many went and the hash of the last one. Entries written by an earlier version have no hash and are counted as `unsealed`. Restoring a backup that brings other lines adds them after the newest one, followed by an `audit.merge` line that names that hash (without a data folder the merged trail is chained again). The chain detects a changed, removed or moved line; it does not protect against somebody who can write the whole file and seal it again, and dropping the newest lines shows only against a `head` noted outside.

`GET /api/v1/audit/export` answers the trail (at most its newest 100 000 lines) as a JSONL file in `jsonl`, with the newest hash (`head`) and the SHA-256 of the file. With `SYNWAVE_AUDIT_SIGNING_KEY_FILE` the file is signed with Ed25519 (`signature`, `public_key`); without it both are null. Each export is written to the audit first.

## Capabilities and state

`GET /api/v1/capabilities` says what is present, so that a client offers no more than that: `arm` is false unless the server is started with `SYNWAVE_ARM_ENABLED=1` (simulated supervisor only), `modes` is `SIMULATION`, `dac_module` and `max_carriers` are null (not known), there is no PA, analyzer, pair or input module, and `services` lists what is switched on.

The transmitter carries `canonical_state`, the one to show, and `reason`. `state` stays for older clients. A stopped unit is `DISARMED_READY`; one that reads as armed is `ARMED_MUTED`, and one whose reading is too old is `DISCOVERY`. `reason` is `NO_CONFIG` before the first configuration, `OPERATOR` after a request to mute, or null.

## Users with a password

With `SYNWAVE_DATA_DIR` set, an administrator (at first with a token of the security file) creates users with one of the six roles. A user signs in and gets a session token, used as `Authorization: Bearer <token>` like any other, until it is closed, expires (`SYNWAVE_SESSION_TTL_MS`), the server restarts or the user is changed. Passwords have at least 10 characters and are stored only as salted scrypt hashes. The one-time codes (TOTP, 6 digits, 30 s) are off until a user switches them on for their own account; their secrets are stored encrypted with the key of `SYNWAVE_SECRET_KEY_FILE`.

These routes are not part of `/api/v1` nor of the radio contract of SYNWAVE-CORE. Every `POST` is written to the audit.

| Route | Who | Body |
|---|---|---|
| `POST /api/auth/login` | anyone | `user`, `password`, and `code` when asked (`details.reason` = `code_required`) |
| `POST /api/auth/logout` | signed in | |
| `POST /api/auth/pin` | the user | `password`, `pin` (6 to 12 digits, or null to remove it) |
| `POST /api/auth/pin-login` | a token of the security file that may read | `user`, `pin`; answers `token`, `expires_at`, `actor`, `role` |
| `GET /api/auth/account` | signed in | |
| `POST /api/auth/password` | the user | `current`, `password` |
| `POST /api/auth/two-factor/start` | the user | `password`; answers the secret, once |
| `POST /api/auth/two-factor/confirm` | the user | `code`; answers `recovery_codes`, once |
| `POST /api/auth/two-factor/recovery` | the user | `password`; answers new `recovery_codes`, once, and the old ones stop working |
| `POST /api/auth/two-factor/off` | the user | `password` |
| `GET /api/auth/sessions` | the user | their open sessions: `id`, `address`, `created_at`, `expires_at`, `current` |
| `POST /api/auth/sessions/close` | the user | `id` of one of their sessions, or `others`: true for all but the one that asks |
| `GET /api/admin/sessions` | administrator | the open sessions of everybody |
| `GET /api/admin/roles` | administrator | the actions, and for each role what it may do and who has it |
| `POST /api/admin/roles` | administrator | `confirm`, `permissions`; off as shipped |
| `GET /api/admin/users` | administrator | |
| `POST /api/admin/users` | administrator | `name`, `role`, `password` |
| `POST /api/admin/users/{name}` | administrator | any of `role`, `disabled`, `password`, `reset_two_factor`; not on oneself |
| `POST /api/admin/users/{name}/sign-out` | administrator | ends every session of that user; not on oneself |
| `POST /api/admin/users/{name}/delete` | administrator | `confirm` |
| `POST /api/admin/backup` | administrator | `passphrase` (12 characters or more); answers the backup |
| `POST /api/admin/backup/restore` | administrator | `passphrase`, `backup`, `confirm` |
| `POST /api/admin/backup/verify` | administrator | `passphrase`, `backup`; opens and checks it and changes nothing |
| `GET /api/admin/backup/schedule` | administrator | the backups the server makes by itself: the latest, the number kept and the last error |

**PIN on the screen of the equipment.** Off unless `SYNWAVE_PANEL_PIN=1`. The server, not the screen, checks the PIN: the request comes with the token of the screen and the name and PIN of a user who set one with their password (a user with two-factor gives the code when setting it, not on the screen). One session for each user, which works only on `/api/v1` and to sign out. It ends after `SYNWAVE_PANEL_SESSION_S` seconds (300) with nobody there: an order, or `POST /api/auth/pin-touch` from the screen while somebody touches it, counts the time again; reading does not. `GET /api/auth/panel` (any token) says whether PINs are on, whether the screen may arm, that time and whether the unit was ever set up (`commissioned`: it has a user or a setting was written).

Whatever the role, a PIN session may at most read, acknowledge, write the settings of the equipment, request a mute, choose the source of a programme and clear a fault whose cause is gone. It never has the permission `configure`, so it cannot apply a multiplex, replace programmes, streams, stations, RDS settings or the timetable, or open a configuration transaction; for a person who holds `configure`, `GET /api/v1/me` says `equipment_settings: true` and `POST /api/v1/settings` and `/rollback` take the settings that need it. With `SYNWAVE_PANEL_ARM=1` it may also arm and activate. It never raises the output ceiling or administers. Its orders are written to the audit with the reason `screen`. Five wrong PINs of a user make it wait a minute; ten in a row remove the PIN. A new password given by an administrator removes it too.

A token of the security file with `"panel": true` is the one of the screen: while PINs are on it may only read and request a mute or a stop, so that everything else goes with the session of a person.

The `id` of a session only names it in these lists: it cannot be used to sign in. `GET /api/admin/roles` answers the lists in force; see [Changing the roles from a client](#changing-the-roles-from-a-client).

### Recovery codes

Switching the one-time codes on answers ten recovery codes (`XXXX-XXXX-XXXX-XXXX`). Each one signs in once, sent as `code` to `POST /api/auth/login`, when the authenticator application is lost; capitals, spaces and hyphens do not matter. The server keeps only their SHA-256 digests. A wrong one counts against the same limit of attempts as a wrong password. The answer to a login made with one, and `GET /api/auth/account`, say how many are left (`recovery_codes_left`). Using one and making new ones are written to the audit. Switching the codes off, or an administrator resetting them, removes them. A backup carries the digests, so a restore brings back the codes that were good when it was made, the used ones included: make new codes after a restore. A user who had the one-time codes on before there were recovery codes has none until they make them.

## Alarms

An alarm is active until its cause is gone; a latched one stays active until `fault.clear`. Acknowledging records who saw it first and does not close it; a second acknowledgement changes nothing. Closed alarms stay in `GET /api/v1/alarms` as history (the latest 1000), with `updated_at` as the time they were closed, and can still be acknowledged. Delays and notices are set in [CONFIGURATION.md](CONFIGURATION.md).

The channels that tell of alarms are set on the unit, never by the API. `GET /api/v1/notifications` says for `webhook`, `syslog`, `email` and `telegram` whether it is `enabled`, what is `waiting`, `sent` and `dropped`, whether it is `failing` and the status of the last failure; no address and no secret. `POST /api/v1/notifications/test` with the command action `notifications.test` and the channel as target and as `parameters.channel` queues a test notice; `INVALID_STATE` when that channel is off.

### Limits of the readings

Every valid reading is watched against the `limits`, `hysteresis`, `raise_delay_ms` and `clear_delay_ms` of its quantity (`GET /api/v1/telemetry/catalog`), replaced by the `alarm.<quantity>.<field>` settings of the installation when written. The alarm has the `code`, severity and latching of the catalog of faults of SYNWAVE-CORE when the quantity has one there (`PA_VSWR_HIGH`, `PA_OVERTEMPERATURE`, `FAN_FAILED`...), and `LIMIT_LOW_WARNING`, `LIMIT_HIGH_ALARM` and the like otherwise; the quantity is in `source`, the instance in `instance_id` and the level and limit in `activation_condition`. A latched one stays until `fault.clear`. A `CRITICAL` one mutes; when none is left the transmitter goes back to `STOPPED`, never towards transmission. A reading that is old, faulty or missing changes nothing. The limits are provisional and protect nothing: the hardware protection is independent.

## Persistence and backups

With a data folder, the configuration in force and its generation, the alarms (latched faults included), the audit, the last request to mute and the start of a holdover outlive a restart. A state that cannot be read is kept aside (`state.json.bad-...`) and raises the latched alarm `STATE_NOT_RESTORED`; a state that cannot be written raises `STATE_NOT_SAVED` and never stops an order.

The data folder also holds `synwave.db` (SQLite, the one Node.js carries), where the whole audit is kept; the rest stays in the JSON files. The first start with it takes in the audit of `state.json` and keeps the file as it was in `state.json.before-database`. `state.json` still carries the newest lines, so an earlier version of the server reads it, and what that version adds is taken in at the next start of the newer one. The schema goes forward one step at a time, each in a transaction, after a copy of the database (`synwave.db.before-v...`). A damaged database is kept aside (`synwave.db.bad-...`), a new one is started from `state.json` and `STATE_NOT_RESTORED` is raised. A database written by a newer version is left untouched, and lines the database does not take wait in memory (at most 1000); both raise `STATE_NOT_SAVED` and never stop an order. To copy the folder by hand, stop the server first.

A backup is encrypted (AES-256-GCM, key by scrypt from the passphrase) and holds that state, the users and their preferences, but not the security file, the key file or sessions. Restoring needs the mute confirmed and the transmitter disarmed; it replaces settings and users, takes a new configuration generation, closes no active alarm, keeps both audits (a backup carries the newest `SYNWAVE_AUDIT_KEPT` lines, not the whole trail) and ends every session. When the security file has no token of an administrator, a backup without an enabled administrator is refused (`details.reason` = `no_administrator`), so that a restore never leaves a server that nobody can manage.

With `SYNWAVE_BACKUP_DIR` the server also makes a backup by itself every `SYNWAVE_BACKUP_HOURS` hours, encrypted with the passphrase of the file `SYNWAVE_BACKUP_PASSPHRASE_FILE`, and keeps the latest `SYNWAVE_BACKUP_KEEP`. The folder has to exist: it is never created, so that nothing lands on the system disk when the other one is not mounted. Each backup is read back after writing; one that cannot be read is removed. A failure is the event `BACKUP_FAILED` and is tried again after an hour. To rehearse a restore without changing anything, send the file to `POST /api/admin/backup/verify`.

## Preflight, monthly report and preferences

`GET /api/v1/preflight` answers one line for each condition of the transmitter and of the server, with `PASS`, `WARNING`, `BLOCK`, `NOT_APPLICABLE` or `NOT_EVALUATED` (nothing reports it: the simulator says nothing about most conditions of the transmitter), and `ready` when nothing blocks or is unknown. `can_arm` is always false: there is no order that arms.

`GET /api/v1/reports/monthly?month=2030-01` answers the hours recorded and with forward power, the interruptions of the readings, the alarms raised and the requests to mute. It is made from what is kept: the history (`SYNWAVE_HISTORY_DAYS`), the latest 1000 closed alarms and the audit kept, from `audit.since`. A figure without data is null, and every figure comes from the simulator.

`GET /api/v1/preferences` answers the language, the theme and the units of whoever asks, with the choices. `POST /api/v1/preferences` with the action `preferences.write`, the target `preferences` and `parameters.changes` changes them. With `SYNWAVE_DATA_DIR` they are kept in `preferences.json`. `rds_profile` says how much of the RDS editor a client shows: `basic`, `intermediate`, `advanced`, `complete` or `rds2`, which is `complete` with the plan of the RDS2 carriers; the other four hide RDS2. It is only a view: it grants nothing and switches nothing on, and RDS2 stays off and simulated.

## Metrics

With `SYNWAVE_METRICS_TOKEN_SHA256`, `GET /metrics` answers figures in the text format of Prometheus: health, active alarms, the valid readings with their `origin`, and the state of the scheduled backup. It takes only the token with that SHA-256, sent as `Authorization: Bearer`, and that token opens nothing else. Without the variable there is no such route. It is outside the contract of `/api/v1`.

## Routes

`GET /api/health` and `GET /api/info` need no token. Everything else does.

| Route | Action |
|---|---|
| `GET /api/v1/me` | `read` |
| `GET /api/v1/preflight` | `read` |
| `GET /api/v1/reports/monthly` | `read` |
| `GET /api/v1/preferences` | `read` |
| `POST /api/v1/preferences` | `read` |
| `GET /api/v1/system` | `read` |
| `GET /api/v1/capabilities` | `read` |
| `GET /api/v1/transmitter` | `read` |
| `GET /api/v1/telemetry` | `read` |
| `GET /api/v1/telemetry/fm` | `read` |
| `GET /api/v1/telemetry/dab` | `read` |
| `GET /api/v1/outputs` | `read` |
| `GET /api/v1/telemetry/catalog` | `read` |
| `GET /api/v1/analyzer` | `read` |
| `GET /api/v1/analyzer/spectrum` | `read` |
| `GET /api/v1/analyzer/waterfall` | `read` |
| `GET /api/v1/analyzer/fm` | `read` |
| `GET /api/v1/analyzer/dab` | `read` |
| `GET /api/v1/history` | `read` |
| `GET /api/v1/history/export` | `read` |
| `GET /api/v1/settings` | `read` |
| `GET /api/v1/settings/catalog` | `read` |
| `POST /api/v1/settings` | `programme`, and that of each setting |
| `POST /api/v1/settings/rollback` | `programme`, and that of each setting |
| `GET /api/v1/alarms` | `read` |
| `GET /api/v1/events` | `read` |
| `GET /api/v1/configs` | `read` |
| `GET /api/v1/config-transactions/{id}` | `read` |
| `GET /api/v1/operations/{id}` | `read` |
| `GET /api/v1/audit/export` | `audit` |
| `GET /api/v1/audit/events` | `audit` |
| `POST /api/v1/config-transactions` | `configure` |
| `POST /api/v1/config-transactions/{id}/stage` | `configure` |
| `POST /api/v1/config-transactions/{id}/validate` | `configure` |
| `POST /api/v1/config-transactions/{id}/prepare` | `configure` |
| `POST /api/v1/config-transactions/{id}/commit` | `configure` |
| `POST /api/v1/config-transactions/{id}/abort` | `configure` |
| `POST /api/v1/alarms/{id}/acknowledge` | `acknowledge` |
| `POST /api/v1/maintenance/clear-fault` | `clear_fault` |
| `GET /api/v1/notifications` | `read` |
| `POST /api/v1/notifications/test` | `administer` |
| `POST /api/v1/rf/inhibit` | `inhibit` |
| `POST /api/v1/transmitter/arm-request` | `arm` |
| `POST /api/v1/transmitter/activate-request` | `transmit` |
| `POST /api/v1/transmitter/stop` | `inhibit` |
| `GET /api/v1/clock` | `read` |
| `POST /api/v1/clock/holdover/renew` | `arm` |
| `GET /api/v1/equipment` | `read` |
| `POST /api/v1/equipment` | `factory` |
| `GET /api/v1/transmitter/level-ceiling` | `read` |
| `POST /api/v1/transmitter/level-ceiling` | `level_ceiling` |
| `GET /api/v1/programs` | `read` |
| `GET /api/v1/programs/{id}` | `read` |
| `POST /api/v1/programs` | `configure` |
| `POST /api/v1/programs/{id}/source` | `programme` |
| `GET /api/v1/programs/{id}/emergency-file` | `read` |
| `POST /api/v1/programs/{id}/emergency-file` | `programme` |
| `GET /api/v1/streams` | `read` |
| `POST /api/v1/streams` | `configure` |
| `GET /api/v1/input-modules` | `read` |
| `POST /api/v1/input-modules/{id}/authorize` | `administer` |
| `POST /api/v1/input-modules/{id}/revoke` | `administer` |
| `POST /api/v1/sim/faults` | `simulate`; exists only with `SYNWAVE_SIMULATOR_CONTROL=1` |

`GET /api/v1/me` tells the caller who its token is and what it may do, with the lists of the security file already applied:

```json
{ "actor": "maria", "role": "operator", "permissions": ["read", "acknowledge", "inhibit"] }
```

A client uses it to name the `actor` of its commands and to offer only what the role may do. The server still checks every command.

`GET /api/v1/events?boot_id=<boot>&sequence=<last seen>` gives the events after that one (the sequence is 1 to 15 plain decimal digits), or `snapshot_required` when the server cannot give all of them. The events of a boot are numbered from 1: `sequence=0` asks for every one of them.

## Commands

The body of every `POST` is a command of [command.schema.json](../schemas/command.schema.json): `command_id`, `actor` (the authenticated user), `target`,
`action`, `timestamp_utc` and, where needed, `reason` and `parameters`.

| Route | `action` | `target` | `parameters` |
|---|---|---|---|
| create | `config.create` | `config` | `txn_id`, `base_generation`, `settings` |
| stage, validate, prepare, commit, abort | `config.stage` and so on | the `txn_id` | |
| acknowledge | `alarm.acknowledge` | the `alarm_id` | |
| clear-fault | `fault.clear` | the `alarm_id` | `alarm_id` |
| inhibit | `rf.inhibit` | `rf` | |
| holdover renew | `holdover.renew` | `clock` | `confirm` |
| level ceiling | `ceiling.set` | `transmitter` | `level_dbm`, `confirm` |
| simulator fault | `sim.fault` | `simulator` | `fault`, `active` |

`settings` is a flat object of 1 to 64 numbers, texts and booleans. Which radio parameters exist is not defined yet, so the server does not interpret them.

The answer holds `data.command` (`command_id`, `operation_id`, `outcome`: `ACCEPTED`, `REJECTED` or `CONFLICT`) and, when accepted, `data.resource`.
Sending the same `command_id` again returns the same answer and does nothing; the same identifier with other content is a conflict. A command whose time differs
from the server's by more than `SYNWAVE_COMMAND_MAX_AGE_MS` is refused, except a request to mute.

## Equipment profile (`/api/v1/equipment`)

What the unit is for and its power model, as the factory fixed it. `GET` (permission `read`) answers:

| Field | Meaning |
|---|---|
| `profile_version`, `revision` | version of the catalog; number to send back as `base_revision` |
| `source` | `default` (nothing fixed: everything available), `factory`, or `unreadable` |
| `purpose` | `FM`, `DAB`, `FM_DAB`; null when unreadable |
| `dac_module` | `ECO`, `PRO` or null |
| `power_model` | `id`, `pa_module_type`, `pa_modules` (1, 2, 3, 4 or 6), `max_fm_w`, `max_dab_w`, `max_level_dbm`; each null when not set |
| `features` | `fm`, `rds`, `dab`, `dab_multiplex`, `dab_streaming`, `eti_edi`, `fm_and_dab` (true or false) |
| `outputs` | `fm` and `dab`: how many outputs to show |
| `setting_groups` | the groups of the settings catalog to show |
| `factory_writable`, `set_by`, `set_at` | whether the factory switch is on; who fixed it and when |

A client hides or disables what `features` says is not available. Nothing is removed: the routes stay and stored values are kept.

The server itself refuses, with `MODE_NOT_SUPPORTED`: enabling a channel of an excluded band (settings and going back), arming or activating while one is enabled, and applying a multiplex to a unit without DAB. With `max_level_dbm` set, a higher ceiling of the output level is refused and nothing is armed above it (`INVALID_STATE`, reason `above_equipment_model`). `max_fm_w` and `max_dab_w` are published and not checked: no power is measured or set here.

`POST` is an operation of the factory, apart from the normal users. It needs, all of them: `SYNWAVE_FACTORY_MODE=1` (off as shipped), a token of the security file (never an account or a PIN session) whose role holds the permission `factory` (none does as shipped; `"permissions": {"factory": ["service"]}` in the security file), a `reason` in the command, `confirm` true, and the RF off and disarmed. The command is `equipment.set` on target `equipment` with `base_revision`, `profile` (null goes back to the default) and `confirm`. It is kept in `equipment.json` of the data folder, a backup does not change it, and it is written to the audit with the profile before and after. A stored profile that cannot be read makes nothing that goes on air available until the factory fixes it again. No client can change who holds `factory`.

## Programme and timetable

The programme is the information that goes with the sound: `service_label` (1 to 16 characters), `short_label` (1 to 8), `radiotext` (up to 64), `dls` (up to 128 bytes of UTF-8), `audio_source` (a name of a-z, 0-9, dot, hyphen, underscore) and `announcements` (a list of `road_traffic`, `transport`, `warning`, `news`, `weather`, `event`, `special_event`, `programme_information`, `sport`, `financial`). No other field is accepted. **The programme is not a configuration transaction and has no way to the transmitter: no timetable, event or override arms, enables or unmutes it.** The server has no link to an encoder or multiplexer yet, so the programme is only kept, shown and announced as events.

| Route | Who | What |
|---|---|---|
| `GET /api/v1/programme` | `read` | The programme in force, where each field comes from, the override and the next change |
| `GET /api/v1/programme/timetable` | `read` | The timetable and its revision |
| `GET /api/v1/programme/preview` | `read` | The changes of the next `days` (1 to 31, 7 by default) from `from` (UTC, now by default), at most 200, and the runs the clock skips |
| `POST /api/v1/programme/timetable` | `configure` | Command `programme.timetable`, target `programme`: `base_revision`, `timetable`. Body up to 256 kB |
| `POST /api/v1/programme/override` | `programme` | Command `programme.override`: `changes`, and `minutes` (1 to 10080); without it, until released |
| `POST /api/v1/programme/release` | `programme` | Command `programme.release` |

A timetable is `time_zone` (a name such as `Europe/Madrid`, or `UTC`), `defaults`, `weekly` and `events` (at most 100 of each):

```json
{
  "time_zone": "Europe/Madrid",
  "defaults": { "service_label": "My station", "audio_source": "playlist" },
  "weekly": [{ "id": "morning", "name": "Morning show", "days": [1, 2, 3, 4, 5], "start": "08:00", "end": "10:00", "changes": { "audio_source": "studio" } }],
  "events": [{ "id": "final", "name": "The final", "start": "2030-06-01T20:00", "end": "2030-06-01T23:00", "changes": { "dls": "Live: the final" } }]
}
```

- Days go from 1 (Monday) to 7 and are the day a run starts. An `end` that is not after the `start` is on the next day; `24:00` is the end of the day.
- What applies, from the bottom up: `defaults`, the weekly entry, the one-off event, the manual override. Each one changes only the fields it sets.
- Two weekly entries, or two events, that overlap and set the same field are a conflict: the whole timetable is refused (`INVALID_SCHEMA`, `details.problems`) and nothing changes. A `base_revision` that is not the one in force is `STALE_REVISION`.
- Times are local to the zone. A time the clock skips when it goes forward is the instant of the jump: a run wholly inside the skipped hour does not happen, and the preview lists it. A time that happens twice when the clock goes back is the first of the two: a run does not repeat.
- The programme follows the clock of the computer, also when it is set back.

Events: `PROGRAMME_CHANGED` (`programme`, `sources`), `TIMETABLE_CHANGED` (`revision`) and `PROGRAMME_OVERRIDE` (`active`). With `SYNWAVE_DATA_DIR` the timetable and the override are kept in `programme.json` and a backup carries the timetable.

## RDS

The RDS data of the FM signal: PI, PS (8 characters), radio text (64), PTY, TP, TA, music or speech, alternative frequencies (at most 25, 87.6 to 107.9 MHz), clock-time and up to 4 other stations (EON: PI, PS, PTY, TP and frequencies). It is switched off until it is set on, which needs a PI. **No route of it reaches the transmitter, and no program takes these settings to an encoder yet** (`encoder_connected` is `false`): `encoder_settings` is the text that SYNWAVE-MUX reads, to be carried over by hand.

| Route | Who | What |
|---|---|---|
| `GET /api/v1/rds` | `read` | `revision`, `settings`, `effective` (what would be on air), `announcements`, `encoder_settings` |
| `POST /api/v1/rds/settings` | `configure` | Command `rds.settings`, target `rds`: `base_revision`, `settings`; those added after the first ones may be left out and keep their value |
| `POST /api/v1/rds/traffic` | `programme` | Command `rds.traffic`: `on`, `minutes` (1 to 60, needed to switch on) and `station` (the PI of another station; the own one when absent) |

With `follow_programme`, the `short_label` of the programme in force is the PS, its `radiotext` is the radio text and `road_traffic` among its `announcements` sets TA. TA is only set for a station with TP. Accents of a programme text are dropped and what RDS cannot carry becomes `?`; `effective.altered` names the fields changed that way. An announcement switched on by hand is not kept over a restart. With `SYNWAVE_DATA_DIR` the settings are kept in `rds.json` and a backup carries them. No event is sent for a change of RDS: clients read the route again. Nothing of this has been checked on a receiver.

`rds2` of the settings is the plan of the three additional carriers of RDS2 (66.5, 71.25 and 76 kHz): `on` and `levels_khz`, one level for each, from 0 (carrier left out) to 3.5 kHz in steps of 0.1, and all RDS carriers together, with 2.0 kHz for the one at 57 kHz, within 7.5 kHz. It is off as shipped and **simulation only**: no encoder takes it, nothing is sent and `encoder_settings` does not change. The `rds2` part of the answer has `simulated`, `applied` (always false), `capability` (`rds2.apply`, which no encoder offers), `carriers`, `total_khz` and `order`, the text `rds2.on` and `rds2.level.1` to `rds2.level.3` that an encoder with that capability would be given. A preset does not hold the plan. The limits are those of the simulation; the deviation allowed on air is set by the rules of each country.

Every feature has a switch in `switches` (`af`, `other_stations`, `ps_modes`, `rt_messages`, `placeholders`, `sequence` on; `schedule`, `timetable`, `sources` off until switched on), and frames, messages, timed texts, slots and sources have their own `enabled`. Switching one off keeps what was set up.

Beside the first fields the settings hold `ps_mode` (`static`, `frames`, `scroll`, `words`, `blocks`), `ps_align`, `ps_text`, `ps_step`, `ps_seconds`, `ps_frames`, `station_name` (what `{station}` stands for), `station_language`, `unknown_text` (a frame or a timed name holds at most 8 characters besides its placeholders, and is cut once filled) and `frequency_mhz` (for `{time}`, `{date}`, `{weekday}`, `{wd}`, `{day_month}`, `{freq}`, `{freq_fm}`, `{freqfm}`, `{fm_freq}`, `{freq_mhz}`), `source_ids`, `timetable` (`week`, `dates`, `default_preset`, `override_preset`, `override_until`, `change_pi`; a slot takes a preset, a dated one goes before the week, then the higher priority; `active` of the answer says what is in force), `rt_messages` (`text`, `also`, `by` time or count, `seconds`, `count`, `every`, `enabled`, `from`, `until`), `rt_clear`, `schedule`, `sequence` (0A, 2A, 14A), `rds_level` (0.01 to 0.06) and `presets`. `unsupported` names what is kept but not sent: SYNWAVE-MUX sends one fixed name and one radio text. What the encoder would take is, for each of the two, the timed message in force, else the data source of highest priority, else the programme, else the fixed text.

### Data sources

| Route | Permission | |
|---|---|---|
| `GET /api/rds/sources` | `read` | `revision`, `types`, `sources` with `status`, `error`, `age_s`, `shown` and `has_password` |
| `POST /api/rds/sources` | `configure` | `base_revision`, `sources` (all of them, at most 8); an empty password keeps the stored one while the address is the same |
| `POST /api/rds/sources/test` | `configure` | `source`: reads it once, without saving it, and answers `ok`, `error` and `shown` (raw value, PS and radio text) |

A source has `id`, `type` (`mqtt`, `http`, `stream`, `tcp`, `file`), `enabled`, `url`, `topic`, `path` (place of the value in JSON), `file`, `username`, `password`, `insecure` (accept a link without TLS), `ps_template` and `rt_template` (`{artist}`, `{title}`, `{value}`, `{station}`, `{date}`, `{time}`), `priority`, `refresh_s`, `max_age_s`, `fallback_ps`, `fallback_rt`, `blocked_words`, `replacements`, `title_case`, `strip_brackets`, `min_chars` and `hide_words`. Redirects are not followed.

A `tcp` source connects to `tcp://host:port` (there is no TLS, so `insecure` has to be ticked), reads one line of at most 4096 bytes and closes: `artist<TAB>title`, `artist - title`, a text, or JSON with `path`. The same rules of internal hosts apply. A text that is not UTF-8 is read as Latin-1, from every kind of source.

The filters are off as a source starts. `strip_brackets` takes out what is between `()` or `[]`; `replacements` change plain text; `blocked_words` takes out whole words, in capitals or not; an item with one of the `hide_words` is not shown at all, nor one of fewer than `min_chars` characters (0 to 64), and then the fallback text counts. Brackets of a template left empty by a missing `{artist}` or `{title}` go too.

## Emergency warning (EWS)

Off as shipped (`ews.enabled` of the server settings, or `SYNWAVE_EWS=1`). Simulated: nothing is transmitted by it.

| Route | Permission | Notes |
|---|---|---|
| `GET /api/v1/ews` | `read` | `enabled`, `active`, `since`, `until`, `actor`, `audio`, `rds`, `text`, `broadcast`, `max_minutes`, `simulated` |
| `POST /api/v1/ews` | `programme` | Command `ews.start` or `ews.stop`, target `ews`, `parameters.confirm` true |

While a warning is in force the RDS settings text carries programme type 31, TP and TA, and the warning text in place of the radio text. With the RDS off (`rds` false) that text has no FM signalling. With `SYNWAVE_EWS_FILE` set to the `ews_file` of SYNWAVE-BROADCAST, the server writes `on` and the message there (printable ASCII; accents are dropped), and `off` at its end and at a restart; `broadcast` says `ok`, `failed` or null. With `ews.audio` on, every programme with an emergency file plays it; its selection is kept and comes back when the warning ends. It never arms, activates or mutes the transmitter. It ends by itself after `ews.max_minutes`, when it is switched off and with a restart of the server. With `ews.resume` on (off as shipped) a restart does not end it: it is kept in `ews-warning.json` of the data folder and comes back with the same end time; a time that is over, a file that cannot be read or a clock that reads earlier than the launch ends it. With `ews.area` set, the text on air (and `text` of the answer) is the warning text, ` - ` and the area, cut at 64 characters. On a screen with PIN sign-in only a person signed in with their PIN can launch it; without PIN sign-in the screen asks for its technician code. DAB signalling is not done.

## Figures of SYNWAVE-BROADCAST (`GET /api/broadcast`)

Every role that reads. What `synwave-fm` says it is generating, from its status file (`SYNWAVE_BROADCAST_STATUS_FILE`): `enabled`, `link` (`off`, `ok`, `stale` after 5 s without a new status, `unreadable`), `origin` (`SIMULATED` or `FILE`, never hardware), `age_ms`, `mpx` with its `rds`, `rds_set`, `uecp` and `ews`. A part that is switched off there is null. `supervision` is the status of `synwave-broadcastd` (`SYNWAVE_BROADCASTD_STATUS_FILE`): `enabled`, `link`, `age_ms`, `state` (`on_air`, `alarms`, `changes`, `packets_sent`, `output_errors`, `tcp_clients`, `tcp_refused`) and `inputs`, each with `input`, `health`, the packet counters, `silent_ms` (null before the first packet), `open` (false while a source that could not be opened is tried again, `input_retry`) and `connected` (TCP sources only, else null). What the RF analyzer receives is under `/api/analyzer`.

## Audio processor (`/api/processor`)

FM and DAB apart, one unit for each channel (`fm:1` to `dab:8`; only the bands of the equipment profile). The stages and settings are those of `schemas/catalog/processor.json`: the FM processor of SYNWAVE-BROADCAST (`synwave-fm`) and the DAB loudness leveller of SYNWAVE-MUX, which has no settings. The processor of the multiplexer's FM signal engine is another one and is not controlled here. Every unit is off as shipped. **Simulation only:** the settings act on a simulated signal and are not sent to `synwave-fm` or to the multiplexer; each FM unit gives the lines of the configuration file of `synwave-fm` (`config_lines`).

* `GET /api/processor` (`read`): catalog, units and presets.
* `GET /api/processor/meters?unit=fm:1` (`read`): input and output peak and RMS, loudness, gain of each stage, spectrum and, in FM, deviation and MPX power. On `/ws`, after the token, `{"type":"meters","unit":"fm:1"}` pushes the same about ten times a second; `"unit":null` stops it.
* `POST /api/processor/units/{id}` (`programme`): `on`, `bypass`, `preset`, `values`.
* `POST /api/processor/presets` and `POST /api/processor/presets/{id}/delete` (`programme`): saved presets (32 at most).

Changes are audited, kept in `processor.json` of the data folder and carried by the backup.

## Programs, streams and input modules

A model of what feeds the signal, on a simulated subsystem: no stream is opened, no audio or multiplex is received, no file is read and nothing is played. None of these routes touches the transmitter.

- A **program** is an FM station or a DAB ensemble (`kind` = `fm` or `dab`) with a `primary` and a `backup` stream. Up to 16.
- A **stream** says where content comes from: `kind`, `address`, `port` and `module_id`. An FM program takes `rtp`, `aes67`, `srt`, `icecast` or `mpx`; a DAB one `edi` or `eti`. Up to 32. No password or key is kept.
- `POST /api/v1/programs` and `POST /api/v1/streams` replace the whole list (`parameters`: `base_revision` and `programs` or `streams`). Both share one `revision`. A stream that a program names cannot be removed.
- `source` is what the rules choose now: `primary`, then `backup`, then `emergency`, then `none`. `POST /api/v1/programs/{id}/source` with `parameters.source` (`auto`, `primary`, `backup`, `emergency`) chooses by hand; a chosen stream that is lost ends in the emergency file, not in the other stream. No waiting times are modelled. `warnings` are `NO_EMERGENCY_FILE`, `ON_BACKUP`, `ON_EMERGENCY` and `NOTHING_TO_PLAY`; they raise no alarm.
- The **emergency file** is registered by its description (`parameters.file`: `name`, `format`, `duration_s`, `size_bytes`, `sha256`, or `null` to forget it). FM takes `wav` or `flac`, DAB one `eti`. The audio itself is not uploaded or checked.
- The **input modules** are simulated. One that is seen is `new` until an administrator sends the `fingerprint` it shows to `.../authorize`; until then its streams are `blocked`. Another key, type or serial makes it `new` again.
- `input_modules` of `GET /api/v1/capabilities` lists the authorized ones that are seen.
- `scheduled_audio_source` repeats the `audio_source` of the programme timetable in force. It changes no program.

Events: `INPUTS_CHANGED` (`revision`) and `PROGRAM_SOURCE_CHANGED` (`program_id`, `source`, `before`). With `SYNWAVE_DATA_DIR` all of it is kept in `inputs.json` and goes into backups.

## Request to mute

`POST /api/v1/rf/inhibit` answers **202**: the request was taken, the RF is not yet known to be silent. The transmitter (in this answer and in `GET /api/v1/transmitter`) then carries `mute_request` with `status`, `requested_at` and `deadline`:

| `status` | Meaning |
|---|---|
| `REQUESTED` | Waiting for a mute reading |
| `CONFIRMED` | The three readings of `mute_feedback`, taken after the request, agree that it is silent |
| `UNCONFIRMED` | They did not agree before the deadline (`SYNWAVE_MUTE_CONFIRM_MS`), or the agreement was lost afterwards |

The transmitter also carries `reference` (the source in use, `null` when it cannot be read; `lost_at`, when the count without a reference started; `remaining_s.fm` and `remaining_s.dab`, `null` while nothing was lost) and `local_only` (`locked`, and `readable`: a lock that cannot be read is taken as set). Both only show what the simulated unit reads: the lock is set on the unit, never through this API. The durations come from `SYNWAVE_TIMING_FILE`; nothing stops or arms because of them yet.

The transmitter also carries `mute_feedback`, the three readings (`null`: missing or old):

| Field | Reading | Agrees with a mute when |
|---|---|---|
| `command_mute` | Mute command held by the FPGA | `true` |
| `rf_permit` | Permit feedback of the inhibit circuit (`RF_PERMIT_FB`) | `false` |
| `rf_silent` | RF detector after the switch (`MUTE_FB`) | `true` |

A client shows the RF as silenced only on `CONFIRMED`. `UNCONFIRMED` raises a latched `CRITICAL` alarm: `RF_MUTE_FEEDBACK_MISMATCH` when a reading contradicts the mute, `RF_MUTE_UNCONFIRMED` when readings are missing or none is new. Each is closed like any latched alarm, by an authorised person. Asking again while the request is pending or unconfirmed, or while one of these alarms is open, does not start a new one: the deadline does not move and the alarm cannot be closed by repeating the request. With `SYNWAVE_BACKEND=supervisor` the request is also sent to the simulated supervisor of SYNWAVE-CONTROL; in both cases only simulated readings are watched.

## Arm, activate and stop

**Simulation only: nothing is transmitted.** `arm-request` and `activate-request` answer `UNSUPPORTED_CAPABILITY` unless the server is started with `SYNWAVE_BACKEND=supervisor` and `SYNWAVE_ARM_ENABLED=1` (off by default), and the supervisor says that it is simulated (`synwave-supervisor-sim --socket-arm`). Each order is sent once, for one request of a person: never at start, never again after a loss or a reconnection, and nothing about it is kept across a restart.

1. `POST /api/v1/transmitter/arm-request` with `parameters.config_generation`, `boot_id` (the current ones) and `destination` (`ANTENNA` or `LOAD`).
2. Read `arm` in `GET /api/v1/transmitter`: `arm_id`, `expires_at`, `summary` and `summary_digest`.
3. Confirm with `POST /api/v1/transmitter/activate-request` and `parameters.arm_id` and `summary_digest`.
4. `POST /api/v1/transmitter/stop` at any time.

### Time without a reference

`GET /api/v1/clock` gives the same `reference`, `time_quality` (`SYNCED` with a reference, `HOLDOVER` without one for up to `SYNWAVE_TIME_HOLDOVER_S`, `UNSYNCED` after that or when it cannot be told) and, in `ocxo`, how much of the tuning range of the oven oscillator is used (`tune_used_percent`) and the date it is expected to run out (`exhaustion_date`). Both are `null` without a fresh reading; the date is also `null` without drift or more than a hundred years ahead. **Simulation:** the figures are made up and nothing measures an oscillator.

`reference` of `GET /api/v1/transmitter` shows since when the time reference is lost and what is left. `POST /api/v1/clock/holdover/renew` with `parameters.confirm` true starts a new period, by order of a person and for FM only. It is refused with `INVALID_STATE` (`details.reason`: `confirmation_required`, `reference_present`, `dab_needs_reference` while a DAB channel is enabled, or `period_not_configured`), `LOCAL_ONLY` or `BUSY`. It arms and starts nothing and closes no alarm.

The ceiling of the output level (`/api/v1/transmitter/level-ceiling`) changes only with the RF off. Changing it needs `level_ceiling` (administrator by default), and raising it or setting the first one also `confirm` true. Unless `SYNWAVE_REQUIRE_CEILING=0`, `arm-request` and `activate-request` answer `INVALID_STATE` with reason `no_level_ceiling` while none is in force. It is written to the audit and kept across restarts; a backup does not change it. Simulation: no level is measured or limited.

With `SYNWAVE_BACKEND=supervisor` there is one ceiling, the one the simulated supervisor holds. An accepted order is sent to it once; the answer still shows the ceiling in force, and a later `GET` shows the new one when the supervisor took it. A refused or unanswered one is written to the audit (`ceiling.value`, `REFUSED` or `UNCONFIRMED`) and raises the event `LEVEL_CEILING_REFUSED` or `LEVEL_CEILING_UNCONFIRMED`; nothing is sent again. `level_dbm` is null also when it cannot be read. The supervisor takes a raise only when started with `--socket-arm`.

Both orders answer 202 and `tx_request` says how each one goes:

| `tx_request.status` | Meaning |
|---|---|
| `REQUESTED` | Asked, waiting for a reading |
| `CONFIRMED` | A later reading shows `ARMED_MUTED`, or `TX_ACTIVE` with the RF permitted and not silent |
| `REFUSED` | The supervisor did not take it; `detail` says why |
| `UNCONFIRMED` | No answer or no such reading before the deadline (`SYNWAVE_MUTE_CONFIRM_MS`), or a critical alarm came first; a mute is asked |

Refusals before anything is sent: `LOCAL_ONLY`, `FAULT_LATCHED`, `CLOCK_NOT_READY`, `REFERENCE_REQUIRED`, `BUSY` (no fresh reading), `STALE_REVISION` (generation, boot, digest, or the summary changed: the unit is disarmed), `EXPIRED`, and `INVALID_STATE` (not disarmed and ready, no such arming, a mute or an order still pending). The supervisor has the last word in every case.

`stop` needs the permission `inhibit`, like the request to mute, and like it is never held back by its age, by a full server or by failed authentications. It drops any arming and any pending order and carries `mute_request`: only `CONFIRMED` says that it is stopped. A simulated unit on air reads `canonical_state` `TX_ACTIVE` and `rf_condition` `ACTIVE`; `transmit` stays `inhibited`, because nothing real is ever on air.

## Answers and error codes

Every answer of `/api/v1` has `request_id`, `timestamp_utc`, `system_boot_id`, `config_generation`, `status` and `data` or `error`
(`code`, `message`, `retryable`, `correlation_id`, `details`). These codes belong to the API and are not the ABI codes of the hardware contract. The codes, their HTTP status and their retry
rule are the single list of SYNWAVE-CORE (`src/shared.ts`, copied with `tools/sync_contracts.py`); the server does not give all of
them yet.

| Code | HTTP | Meaning |
|---|---|---|
| `INVALID_SCHEMA` | 400 | The request does not match its schema |
| `PAYLOAD_TOO_LARGE` | 413 | More than 16 kB |
| `UNAUTHENTICATED` | 401 | No token, or a wrong one |
| `PERMISSION_DENIED` | 403 | The role may not, or the actor is someone else |
| `LICENSE_DENIED` | 403 | Not given yet: the licence does not allow it |
| `NOT_FOUND` | 404 | No such resource |
| `STALE_REVISION` | 409 | Built on an older configuration generation |
| `STALE_COMMAND` | 409 | Time of the command outside the window |
| `ID_CONFLICT` | 409 | Identifier already used for something else |
| `INVALID_STATE` | 409 | The current state does not allow it |
| `EXPIRED` | 409 | The time of an arming ran out |
| `INCOMPATIBLE_HARDWARE` | 422 | The validation did not pass; `details.report` says why |
| `RF_PLAN_CONFLICT` | 422 | The frequency plan of the settings conflicts; `details.errors` says why |
| `UNSUPPORTED_CAPABILITY` | 422 | This unit does not do that, for example arming that is switched off |
| `MODE_NOT_SUPPORTED`, `PA_ROUTE_UNAVAILABLE`, `CALIBRATION_INVALID`, `INTEGRITY_ERROR` | 422 | Not given yet |
| `FAULT_LATCHED` | 423 | A latched fault has to be recovered first |
| `LOCAL_ONLY` | 423 | Only the local operator may do that now |
| `CLOCK_NOT_READY`, `REFERENCE_REQUIRED` | 423 | The supervisor reads the clocks or the time reference as not met (arm and activate) |
| `RF_CHAIN_OPEN`, `SYNC_NOT_READY` | 423 | Not given yet |
| `INTERLOCK_OPEN` | 423 | A safety condition does not hold; `details.blockers` names them |
| `RESOURCE_EXHAUSTED` | 429 | Too many commands or transactions kept |
| `RATE_LIMITED` | 429 | Too many failed authentications |
| `BUSY` | 503 | No fresh telemetry from the subsystem |
| `INTERNAL_FAULT` | 500 | Internal fault |
| `TIMEOUT` | 503 | Not given yet: it did not start in time |

## Updates of the programs

Only the roles `service` and `administrator`, with the same `Authorization` header. These routes are not part of `/api/v1` nor of the radio contract of SYNWAVE-CORE. Both ways are off unless switched on (`SYNWAVE_UPDATE_GITHUB`, `SYNWAVE_UPDATE_UPLOAD`).

| Route | What it does |
|---|---|
| `GET /api/admin/update` | switches, installed versions, the package waiting for a decision and the last report |
| `POST /api/admin/update/github` | `{"component": ...}` (one of the components below): downloads the newest release and checks it; installs nothing |
| `POST /api/admin/update/upload` | the package as `application/octet-stream`, its name in `X-Synwave-File` and its signature in `X-Synwave-Signature`; installs nothing |
| `POST /api/admin/update/install` | `{"plan_id": ..., "confirm": true}`, with `"downgrade": true` for an older version and `"at"` (ISO 8601 with time zone, up to 30 days ahead) for a later time; two steps |
| `POST /api/admin/update/cancel` | `{}`: takes a scheduled installation back |
| `POST /api/admin/update/rollback` | `{"component": ..., "confirm": true}`: back to the previous version; two steps |

**Two steps.** The first request of an installation or a return changes nothing and answers `confirmation.id`. The same person repeats the same order with `"confirmation": "<id>"` within two minutes; the identifier is used once.

**The transmitter.** An installation or a return starts only with the mute confirmed and the transmitter disarmed (`quiet` in the view), otherwise `not_quiet`. Nothing here mutes or arms. Afterwards the transmitter stays muted until a person asks otherwise.

**Scheduled installation.** It outlives a restart, is checked again at its time, waits up to one hour for the transmitter to be quiet and is dropped after that. While one is scheduled no other package is accepted (`scheduled`).

**Periodic search.** While `SYNWAVE_UPDATE_GITHUB=1` the server can look for a newer release every `SYNWAVE_UPDATE_CHECK_HOURS` (0, the default: only when asked), downloads and checks it and leaves it waiting, with the event `UPDATE_AVAILABLE`. It never installs on its own.

A refusal carries the usual error code and `details.reason`: `disabled`, `unavailable`, `no_key`, `not_installed`, `busy`, `bad_name`, `bad_signature`, `bad_hash`, `bad_archive`, `unsafe_path`, `wrong_content`, `too_large`, `no_release`, `incomplete_release`, `github_unreachable`, `plan_changed`, `already_installed`, `downgrade_unconfirmed`, `nothing_to_restore`, `confirmation_missing`, `confirmation_expired`, `not_quiet`, `scheduled`, `nothing_scheduled`, `bad_request`.

**Components.** `GET /api/admin/update` lists them in `components`, each with `installed` (`null`: not on this machine, or unknown) and `can_restore`:

| Component | Repository of the release | Folder under `/opt/synwave` | Restarted after it |
|---|---|---|---|
| `server` | SYNWAVE-SERVER | `server` | `synwave-server` |
| `studio` | SYNWAVE-STUDIO | `studio` | nothing |
| `analyzer` | SYNWAVE-RF-ANALYZER (signed wheel) | `analyzer` | `synwave-analyzer`, when it runs |
| `mux` | SYNWAVE-MUX | `dab` | `synwave-stations`, when it runs |
| `encoder` | SYNWAVE-ENCODER | `encoder` | `synwave-stations`, when it runs |
| `tools` | SYNWAVE-TOOLS | `dab-tools` | nothing |
| `os` | SYNWAVE-OS (units, web front, control scripts) | `os` | `synwave-os-apply`, which restarts what was running |
| `agent` | SYNWAVE-SERVER (the update agent) | `update-agent` | nothing: the next request runs the new one |

Only `server` and `studio` are installed where they are missing; for the rest the machine must have the part already (`not_installed`). The screen and the nodes have their own firmware and are not updated through these routes. A release carries `synwave-<component>-<version>.tgz` (the analyzer: `synwave_analyzer-<version>-py3-none-any.whl`), `.sha256` and `.sig`. The signature is Ed25519, 128 hexadecimal digits, over `synwave-pkg/1|<component>|<version>|<sha256>`; `tools/sign_package.mjs` writes both files.

The server only receives and checks. The installation is done by the update agent (`dist/update-agent.mjs`), started by systemd when the request file appears, with its own settings in a file only root can write: `SYNWAVE_AGENT_ENABLED=1`, `SYNWAVE_UPDATE_PUBLIC_KEY`, and optionally `SYNWAVE_AGENT_ALLOW_DOWNGRADE=1`, `SYNWAVE_UPDATE_PREFIX` (default `/opt/synwave`), `SYNWAVE_UPDATE_DIR`, `SYNWAVE_UPDATE_STATE_DIR` and `SYNWAVE_AGENT_HEALTH_URL`. It installs into `<prefix>/releases` and switches the link `<prefix>/<component>`; the previous version is kept.

### Packages of the operating system

For an administrator only, off unless `SYNWAVE_UPDATE_SYSTEM=1`; the machine needs the program of SYNWAVE-OS that does it (`SYNWAVE_CONTROL_DIR`).

| Route | What it does |
|---|---|
| `GET /api/admin/update/system` | `enabled`, `available`, `pending`, `quiet` and `report`: `state`, `action`, `finished_at`, `packages` (`name`, `from`, `to`), `digest`, `reboot_required`, `blocked`, `error` and `log` (last lines of apt) |
| `POST /api/admin/update/system/check` | `{}`: reads the package lists again and lists what would be upgraded; installs nothing |
| `POST /api/admin/update/system/apply` | `{"digest": <report.digest>, "confirm": true}`, in two steps: upgrades exactly that list. Needs the transmitter muted and disarmed |

Never a new release of the distribution (`blocked: new_distribution`), never a package removed and never a restart of the machine: `reboot_required` says one is waiting. Upgrading may restart services and interrupt the programme.

## The server program

For an administrator only, apart from `/api/v1`. Nothing here touches the transmitter.

| Route | Content |
|---|---|
| `GET /api/admin/system` | Version, health, alarm counts, Node, platform, uptime, memory, load, data folder and disk, broker, whether a restart is offered (`restart_available`) and the analyzer service (`analyzer_service`) |
| `GET /api/admin/system/logs` | The last 500 lines of the console of the server, kept in memory since its start, with secrets removed |
| `GET /api/admin/system/diagnostics` | One document to hand over when there is a problem: the above, the switches, alarms, events, audit and log. No path, broker address, key, token or password; people by role, settings by name only. Written to the audit |
| `POST /api/admin/system/restart` | `{"confirm": true}`: the process ends with status 75 and the service manager starts it again. Off unless `SYNWAVE_RESTART_ENABLED=1`. Written to the audit |

| `POST /api/admin/system/analyzer` | `{"on": true, "confirm": true}`: asks the machine to switch its RF analyzer service (simulation) on or off. Answers `{"requested": true, "on": true}`. Written to the audit |

A refused restart is `409 INVALID_STATE` with `details.reason` `restart_disabled`, `restart_unavailable` or `restart_too_soon` (with `details.retry_after_s`), or `400 INVALID_SCHEMA` with `confirmation_missing`. An accepted one answers `{"restarting": true}`, and about half a second later the process ends. Sessions are kept in memory, so everybody signs in again; a client waits for `GET /api/health` (up to a minute) before it does. Both orders are for an administrator, not for the token of the screen.

`analyzer_service` is `{"available": false}` where the installation cannot switch it, else `{"available": true, "installed", "on", "pending", "last"}`, `last` being `null` or `{"on", "ok", "finished_at"}`. The request is done by the machine, which then restarts this server: sessions end as above. A refused order carries `analyzer_unavailable`, `analyzer_not_installed`, `bad_request` or `confirmation_missing`.

## Server settings

For an administrator only: a PIN session of the screen and the token of the screen do not reach them.

| Route | Content |
|---|---|
| `GET /api/admin/settings` | `{"groups": [{"id", "items": [...]}], "restart_pending"}` |
| `PUT /api/admin/settings` | `{"changes": {"session.duration_s": 3600, "panel.session_s": null}}`; `null` goes back to what the environment or the factory say. Answers the same as `GET` |

The groups are `session`, `network`, `stations`, `analyzer`, `mqtt`, `updates`, `notices` and `system`. Each item has `key`, `type` (`integer`, `boolean`, `text` or `choice`), `value`, `default`, `editable`, `applies` (`now` or `restart`), `source` (`saved`, `environment` or `default`) and, when they apply, `min`, `max`, `choices` and `unit`. `restart_pending` is true while a saved value waits for a restart. An address that may hold a secret in its path or query (`mqtt.broker`, `notices.webhook_url`) is answered as scheme, host and port only, with `redacted` true when more is saved: a client sends it again only when the person writes a new one. An empty address switches that link off.

A change is taken whole or not at all. A refusal is `400 INVALID_SCHEMA` with `details.key` and `details.reason`: `unknown_key`, `read_only`, `no_data_folder`, `wrong_type`, `out_of_range`, `not_a_choice`, `bad_address`, `holds_a_secret` (a password or token of the installation would go to another computer) or `conflict` (it does not fit the rest of the configuration). Each change, and each refused one, is in the audit as `server_settings.write`. No token, password, key or path of a key is ever answered. The keys and what may be changed are in [Configuration](CONFIGURATION.md#settings-from-a-client).

## Nodes

The nodes (modules) of the unit: power amplifiers, power supply and fan board. They are **simulated**: no bus exists yet. These routes are not part of `/api/v1` nor of the radio contract of SYNWAVE-CORE. Enrolling or removing a node changes only the list of nodes: it does not arm, enable or mute anything, and no transmit condition is met by it.

| Route | Who | What it does |
|---|---|---|
| `GET /api/nodes` | every role that reads | the enrolled nodes and those that answer and are not enrolled |
| `POST /api/nodes/{node_id}/enrol` | administrator | `{"fingerprint": ..., "confirm": true}`: enrols the unit with that fingerprint answering at that place |
| `POST /api/nodes/{node_id}/delete` | administrator | `{"confirm": true}`: takes it off the list; if it still answers it is shown as discovered |

Each node has `node_id` (its place), `kind`, `fingerprint`, `firmware`, `enrolled`, `last_seen_age_ms` and `status`:

| `status` | Meaning |
|---|---|
| `discovered` | Answers and is not enrolled |
| `online` | Enrolled and well |
| `silent` | Enrolled and not heard for `SYNWAVE_FRESHNESS_MS` |
| `fault` | Says that something is wrong |
| `replaced` | Another unit answers at that place; `answering` holds its fingerprint. Remove the node and enrol the new unit |
| `conflict` | Two units answer at the same place; neither can be enrolled |

A change of status of an enrolled node is the event `NODE_STATUS`; `NODE_ENROLLED` and `NODE_REMOVED` record the orders, which are also written to the audit. The enrolled list is kept in `nodes.json` of the data folder and goes into backups. A refusal carries `details.reason`: `confirmation_missing`, `already_enrolled`, `fingerprint_mismatch` or `address_conflict`; a place where nothing answers is `NOT_FOUND`.

A node that sends an alarm number that is not in the catalog of the bus raises `NODE_ALARM_UNKNOWN`: a warning that latches nothing, with the node in `source` and the number in `instance_id`, one for each node and number. An answer of that node without the number closes it; silence does not.

## Live readings

`GET /api/v1/telemetry` answers one `telemetry` document for each quantity of the catalog of SYNWAVE-CORE (power, standing wave ratio, voltages, currents, consumption, temperatures, fans, frequency, reference, system, FM and DAB numbers): `metric_id`, `instance` when there are several, `value` (null when there is none, never 0 in its place), `unit`, `quality`, `timestamp`, `sequence`, `age_ms` and `origin`. `GET /api/v1/telemetry/catalog` gives the names in eight languages, units, ranges and default limits.

`GET /api/v1/telemetry/fm` and `/dab` answer `{"channels": [...]}`: a snapshot for each channel switched on in the settings, or for channel 1 when none is (`fm-telemetry` and `dab-telemetry` schemas 1.0: audio levels, multiplex signal and spectrum, pilot, RDS; ensemble, sub-channels, services, FIC, MSC, ETI, EDI, TIST and errors).

Everything says `"origin": "SIMULATED"`: there is no hardware and every figure is made up. A client shows it as simulated. The pretend equipment has no carrier, so power is 0 and the figures that need one are null; `SYNWAVE_SIM_CARRIER=1` shows the figures of a pretend carrier, which a request to mute takes away. Neither emits anything nor moves the transmitter.

### DAB chain service

With `SYNWAVE_DAB_CHAIN_FILE` set ([CONFIGURATION.md](CONFIGURATION.md)), `GET /api/v1/telemetry/dab` carries `chain` beside `channels`: the encoder and multiplexer service of the same computer (simulation). `link` is `ok`, `stale`, `unreadable` or `invalid`; unless it is `ok` every figure is null and the lists are empty, and only the age of an old file is kept. It is not part of `channels` nor of the WebSocket message.

`chain` also carries what the multiplexer of SYNWAVE-MUX writes about its network use, which is switched on only in the settings of the chain service (`mux.zmq_enabled`, `mux.watch_multiplex`, `mux.destination.N` and `mux.destination.N.enabled`, all off as shipped): `level_left` and `level_right` of a sub-channel fed by a ZeroMQ encoder (highest sample, 0 to 32767), the input state `disabled` (a ZeroMQ input whose switch is off), `multiplex_updates`, `multiplex_refused` and `destinations` (`id`, `kind`, `enabled`, `packets`, and `errors` for UDP or `connected`, `connections` and `discarded` for TCP). `chain.network` is the object of the settings in use (`zmq_enabled`, `watch_multiplex`, `inputs`, `destinations` with address and port), or null from a service that does not write it. `multiplex.apply` writes them (below).

For the audio that the chain codes itself (`aac:` and `mp2:`), a sub-channel of `chain` also carries `codec`, `input_kind` (`file`, `sdp`, `http`, `https`, `alsa`, `rtp`, `test`), `channel_mode` and `audio` (`state`, `restarts`, `starved_frames`, `level` with the VU meters), and `chain.audio_settings` lists each source as it is set (`subchannel`, `codec`, `input`, `channel_mode`, `sbr`, `silence_after_s`, `tls_verify`, `chosen`).

**Addresses and users who only read.** A user whose role holds no permission beyond reading (a viewer, or the screen before a PIN) is not told where the EDI is sent or where audio is taken from: `edi.destination` of the DAB telemetry is null (HTTP and WebSocket), the addresses of `chain.network` are empty, `chain.audio_settings[].input` is null, the settings `dab.N.edi_destination` are empty in `/api/v1/settings` and `/api/v1/configs`, and the station report has empty EDI destinations.

`POST /api/v1/dab/multiplex` (permission `configure`, action `multiplex.apply`) hands a whole `multiplex.conf`, the network settings of the chain as `network`, or both to that service, with `confirm: true`; `network` alone keeps the multiplex in use, without it the network settings in use stay, and it replaces the whole object (`{"zmq_enabled": false, "watch_multiplex": false, "inputs": [{"subchannel": 1, "address": "127.0.0.1", "port": 9201}], "destinations": [{"id": 1, "kind": "udp", "address": "192.0.2.10", "port": 12000, "pft": true, "fec": 2, "enabled": true}]}`). `GET /api/v1/dab/multiplex` says `takes_network`; without it `network` is refused (`network_not_taken`). `POST /api/v1/dab/multiplex/revert` also brings the earlier network settings back. `POST /api/v1/dab/multiplex/revert` asks for the one that ran before.

The same order may carry `sources`, the audio sources of the chain, alone or with the others: a list of `{subchannel, codec: "aac" | "mp2", input, channel_mode?, sbr?, silence_after_s?, tls_verify?}`. The list is complete: the sub-channels in it take these sources, the others follow the settings file of the chain, and an empty list returns all of them to that file. `GET /api/v1/dab/multiplex` says `takes_sources` (without it: `sources_not_taken`) and `sources_on`, the switch `sources` of `/api/stations/switches` (on as shipped; off refuses any list but an empty one with `feature_off`). `file:` and `sdp:` are names inside the audio folder of the chain service (`audio_dir`); `tls_verify` is on unless false, and the certificate of `https://` is then checked. The server checks the shape of the text and writes it to `SYNWAVE_DAB_APPLY_FILE`; the service checks it with the multiplexer, starts it again and keeps the one before when the new one does not run, so the order is answered `pending` and `GET /api/v1/dab/multiplex` says what became of it: `applied`, `rejected` or `rolled_back` with a `detail`, or `no_answer` after a minute. The order and its result are written to the audit. Simulation; nothing is transmitted.

### Several outputs

Up to 8 FM and 4 DAB outputs run at once. `GET /api/v1/outputs` always lists the twelve: whether each one is switched on (its setting `fm.N.enabled` or `dab.N.enabled`), frequency or block, name, quality and, for a multiplex, the state of its chain service. Everything is simulated.

Each multiplex has a chain service of its own. `channel` (1 to 4, 1 when left out) names it: as a query of `GET /api/v1/dab/multiplex` and as a parameter of `multiplex.apply` and `multiplex.revert`. `GET /api/v1/telemetry/dab` carries `chain`, that of multiplex 1, and `chains` with its `channel` each when another one is set up ([CONFIGURATION.md](CONFIGURATION.md)).

## RF analyzer

The server reads the HTTP API of SYNWAVE-RF-ANALYZER and offers it with its own sessions and roles; a client never talks to the analyzer. It asks (`GET`), and passes on the one order of the section below. Off until `SYNWAVE_ANALYZER_URL` is set ([CONFIGURATION.md](CONFIGURATION.md)); `capabilities.analyzer` says whether it is.

Every answer is `{enabled, link, link_age_ms, reading}`. `reading` is the document of the analyzer, with its `state`, `stale`, `age_s`, `simulated` (`true`: a synthetic signal; `null`: nobody knows) and `calibrated: false`. Levels are relative (dBFS): they are not power.

| `link` | Meaning |
|---|---|
| `off` | No analyzer is configured |
| `waiting` | Not asked yet |
| `ok` | It answered |
| `unreachable` | No answer, or none in time |
| `refused` | It did not take the token |
| `invalid` | The answer is not the one of an analyzer |

Unless the link is `ok`, `reading` is `null`: no old figure stands in for a missing one.

`GET /api/v1/analyzer` also carries `mask` (`limits`, `exceeded`, `worst_margin_db`, `worst_offset_hz`, `simulated`, `measured_at`). Two different measurements in a row that exceed the DAB mask raise the warning `DAB_MASK_EXCEEDED` (805), and two that pass close it. No answer, an old result or a block without a DAB signal changes nothing, also after a restart. The alarm moves nothing on the transmitter. A receiver adds its own noise, so a failure at the far end of the mask may be the receiver's.

### Limits of the RF analyzer

`GET /api/analyzer/alarms` (every role that reads; 600 a minute from one address, then 429) answers `enabled`, `features` and `checks`, each with `id`, `code`, `unit`, `settings`, `state` (`off`, `unknown`, `ok`, `exceeded`), `value`, `simulated` and `measured_at`. `POST /api/analyzer/alarms` with `{"checks": {"mer": {"min_db": 20}}}` changes them (configure, administer or service; audited as `analyzer.alarms`). A verdict needs two different measurements in a row that agree; a missing or old value and no answer change nothing.

| Check | Alarm | Settings (factory) |
|---|---|---|
| `dab_mask` | `DAB_MASK_EXCEEDED` | `enabled` (on), `mask` (`SYNWAVE_ANALYZER_DAB_MASK`) |
| `fm_mask` | `RF_FM_MASK_EXCEEDED` | `enabled` (on) |
| `mer` | `RF_MER_LOW` | `enabled` (on), `min_db` (15) |
| `echo` | `RF_ECHO_OUTSIDE_GUARD` | `enabled` (on), `max_db` (-15) |
| `deviation` | `RF_DEVIATION_HIGH` | `enabled` (on), `max_hz` (77000) |
| `pilot` | `RF_PILOT_OUT_OF_RANGE` | `enabled` (on; switch it off for a mono station, which has no pilot), `min_hz` (6000), `max_hz` (7500) |
| `frequency` | `RF_FREQUENCY_ERROR_HIGH` | `enabled` (on; the error of an uncalibrated receiver is part of the figure), `max_hz` (500) |
| `tii` | `RF_TII_MISMATCH` | `enabled` (on), `expected` (list of `"main:sub"`; empty as shipped, and while it is empty nothing is raised) |

`POST /api/analyzer/options` with `{"features": {"dab_tii": false}}` switches parts of the report (kept by the server and sent again after a restart of the analyzer) and `{"simulation_fault": "echo"}` puts a SIMULATED fault in the synthetic signal of the analyzer (not kept; refused when what is measured is not synthetic). The answer is `{"options": ...}`, as in `GET /api/v1/analyzer` (`reading.options`).

### Tuning the receiver

**Campaigns and FM history.** `GET /api/analyzer/campaigns`, `/campaigns/run?id=&format=json|csv|pdf&lang=`, `/campaigns/compare?a=&b=&format=&lang=` and `/fm/history` (permission `read`) and `POST /api/analyzer/campaigns` and `/fm/history` (who tunes the receiver) hand the documents and the orders of SYNWAVE-RF-ANALYZER on unchanged; CSV and PDF reports keep their content type. Refusals: `analyzer_not_accepted`, `analyzer_without_document`, `analyzer_busy`, `analyzer_unreachable`. The features `fm_figures`, `fm_itu` and `fm_history` are switched with `POST /api/analyzer/options`; all of it is as the analyzer comes until switched on.

`POST /api/analyzer/tuning` (apart from `/api/v1`, like the routes of the stations) takes one or more of `frequency_hz`, `sample_rate_hz` (the width seen) and `gain_db`, as numbers, and passes them to the analyzer, which checks their ranges. It is **reception only**: nothing of it touches the transmitter. It takes the permission of the stations (`configure` or `administer`: by default the engineer and the administrator) or the role `service`; never a PIN session of the screen. Every order is written to the audit (`analyzer.tune`) and at most 60 per minute are taken from one address. The answer carries `tuning` (`tunable`, `frequency_hz`, `sample_rate_hz`, `gain_db`, `spans_hz`), which is also in the `reading` of `GET /api/v1/analyzer`.

| Error | Meaning |
|---|---|
| `INVALID_SCHEMA` | Not one of the three figures, or one the analyzer does not take |
| `UNSUPPORTED_CAPABILITY` | No analyzer, or one that cannot be tuned (a recording, or an older version) |
| `BUSY` | The analyzer does not answer or did not take the order |

### Smaller waterfall

`GET /api/v1/analyzer/waterfall` can be asked for a smaller answer, for a client with little memory: `?rows=60&cols=256`. Without them it is the document of the analyzer as it is, which can take several MiB.

| Parameter | Meaning |
|---|---|
| `rows` | Only the newest rows, at most this many (1 to 600); the order stays oldest first |
| `cols` | At most this many levels in each row (1 to 16384). Each one is the strongest of its stretch of the row, so that a narrow signal is not lost; `bin_hz` becomes the width of a level of the newest row |

Each is optional. A row that already fits is not changed, and a value outside its range answers `INVALID_SCHEMA`.

## History

One line of all the readings is kept every `SYNWAVE_HISTORY_INTERVAL_MS` (10 s), in one file for each UTC day under `history/` of the data folder, for the days of the setting `system.history_days`, or `SYNWAVE_HISTORY_DAYS` (1, that is 24 hours) while it is not written. An installation that already holds more than two days of files and never set either keeps 30, so that an upgrade removes nothing. Without a data folder only the latest 720 lines are kept, in memory. A figure that is not valid is kept as null. The history is not part of a backup.

`GET /api/v1/history?metric_id=pa.forward_power&instance=1&from=...&to=...&limit=...` answers `{metric_id, instance, unit, origin, from, to, thinned, points: [{t, value, min, max}]}`. `to` is now and `from` one hour before it when not given; the range is at most 31 days; more lines than `limit` (1000, at most 5000) are gathered in equal spans of time, with their mean, minimum and maximum.

`GET /api/v1/history/export?metric_id=pa.forward_power%231,thermal.board_temperature&from=...&to=...` answers `{filename, format, rows, truncated, csv}`, where `csv` is the file: `timestamp_utc,metric_id,instance,value,unit,origin`. Without `metric_id` every quantity is exported; `#instance` (written `%23` in the address) narrows one. At most 100000 rows.

## Settings

`GET /api/v1/settings/catalog` gives every setting of SYNWAVE-CORE: type, range, factory value, permission, instances, names in eight languages and `apply` (`live`, `live_gap` or `rf_off`). `GET /api/v1/settings` answers `{settings_version, generation, rf_off, can_rollback, values}` with every value in force. It also carries `history_space` (`{bytes_per_day, used_bytes, days_max}`, or null without a data folder, before the first line or when the disk cannot be read): raising `system.history_days` above `days_max` is refused with `INVALID_STATE`; `days_max` leaves a tenth of the volume free. Lowering it is always accepted and the older files go at the next UTC day. Alarm limits are written as `alarm.<quantity>.<field>` and appear once written.

`POST /api/v1/settings` is a command (`action` `settings.write`, `target` `settings`) with `parameters` `{base_generation, changes: {"fm.1.frequency_hz": 100500000}, confirm}`. It is all or nothing: a wrong setting refuses the whole change, and `error.details.errors` lists `{setting, code, reason}`. A change of a setting that is not `live` needs `confirm: true` (`details.reason` = `confirmation_required`). An `rf_off` setting is refused while `rf_off` is not true; unknown blocks. A change makes a new generation, the answer's `resource` is the new view, and each changed setting is written to the audit with its value before and after. `POST /api/v1/settings/rollback` (`settings.rollback`, `{base_generation, confirm}`) puts the values before the last change back, with the same checks. No setting arms or starts emission. The settings are kept in the data folder and go into backups; the simulated readings follow them. The configuration transactions do not take a setting of the catalog.

## WebSocket `/ws`

On connection the server sends its status. To receive more, the first message has to be `{"type": "auth", "token": "<token>"}` within ten seconds;
otherwise the connection is closed. The server then sends `{"type": "snapshot", "data": ...}`, then `{"type": "event", "event": ...}` for each event and
`{"type": "telemetry", "readings": [...], "fm": [...], "dab": [...]}` for each reading. No order is accepted here. A browser page may connect only if its origin is in `SYNWAVE_ALLOWED_ORIGINS`.
A channel whose session was closed or expired, or whose account was changed or removed, gets nothing more and is closed with code 1008. At most
`SYNWAVE_WS_MAX_CLIENTS` channels are open at once.

## MQTT

Off unless `SYNWAVE_MQTT_URL` is set. The server publishes and subscribes to nothing, so no MQTT message can change anything, least of all the RF. User, password and the authority of an `mqtts://` broker come from the configuration ([CONFIGURATION.md](CONFIGURATION.md)); users and access lists are kept by the broker.

The status and the last will carry `contract`, the version of these topics and messages (`1.0`).

| Topic | Content | Retained |
|---|---|---|
| `synwave/server/status` | Status of the server; `offline` as last will | yes |
| `synwave/server/events` | Each event | no |
| `synwave/server/alarms` | Active alarms, with `boot_id` and time, after each reading | no |
| `synwave/server/telemetry` | Readings, with `boot_id` and time | no |

## Limits of this version

- Without `SYNWAVE_DATA_DIR` everything is kept in memory. With it, events, open transactions and known commands are still forgotten on restart.
- The subsystem is simulated. The freshness limit (`SYNWAVE_FRESHNESS_MS`, 3 s) is a value for the simulator, not a figure from measurement or safety analysis.
- The server speaks plain HTTP. It listens on this computer only unless `SYNWAVE_ALLOW_PLAINTEXT_REMOTE=1`, which is meant for use behind a TLS proxy.

## Streaming stations (`/api/stations`)

The status (`report`) also says `external_inputs` (`zmq`, `tcp`, `udp`) and `network`. A station takes `external_encoder` (`""` or `zmq:ADDRESS:PORT`, `tcp:ADDRESS:PORT`, `udp:ADDRESS:PORT`: where the multiplexer listens for an encoder of yours) and `channel_mode`; its alarms add `ZMQ_OFF` and `PORT_TAKEN`, its `on_air` is `external` and it has no levels or audio. `POST /api/stations/network` takes `{"zmq_enabled": bool, "watch_multiplex": bool, "destinations": [{"id", "kind", "address", "port", "pft", "fec", "enabled"}]}` and answers `{"network": {...}}`; `inputs` is refused with code `use_station`.

Not part of `/api/v1` nor of the OpenAPI contract yet. Answers have the usual envelope; off unless the station service is set up ([CONFIGURATION.md](CONFIGURATION.md)).

| Request | Permission | What it does |
|---|---|---|
| `GET /api/stations` | `read` | `enabled` and the `report` of the service: each station with its source on air, levels, title, state of its multiplexer input and alarms; and `switches` of the editor |
| `POST /api/stations/switches` | `configure` or `administer` | turn functions of the editor on or off (below) |
| `POST /api/stations`, `POST /api/stations/{id}`, `POST /api/stations/{id}/delete` | `configure` or `administer` | add, change, remove |
| `GET`, `POST /api/stations/{id}/logo`, `POST /api/stations/{id}/logo/delete` | `read` / `configure` | the logo (the body of the upload is the picture, at most 2 MB) |
| `GET /api/stations/{id}/listen` | `read` | its audio while the session lasts: 16 bit PCM, 48 kHz, stereo |
| `POST /api/stations/monitor` `{"station": n or null}` | `configure` or `administer` | play it on the audio output of the computer |
| `GET /api/stations/levels` | `read` | only the measured levels of each station and of the stream under test, to be asked many times each second |
| `POST /api/stations/ensemble` | `configure` or `administer` | `label`, `short_label`, `id` (EId), `ecc` of the multiplex |
| `POST /api/stations/order` `{"ids": [...]}` | `configure` or `administer` | order of the services |
| `POST /api/stations/network` | `configure` or `administer` | `zmq_enabled`, `watch_multiplex` and `destinations` of the multiplex of the stations (below); what is not named stays |
| `POST /api/stations/leveller` `{"leveller": "synwave", "loudnorm" or ""}` | `configure` or `administer` | general loudness leveller of the stations that name none (`""`: the one of the service) |
| `POST /api/stations/files` `{"eti": bool, "edi": bool}` | `configure` or `administer` | write ETI and EDI to files; off as the service ships them, what is not named stays |
| `POST /api/stations/output` `{"running": bool}` | `configure` or `administer` | start or stop the multiplexer and the encoders; nothing is transmitted |
| `POST /api/stations/setups` | `configure` or `administer` | `action` `save`, `load`, `duplicate`, `delete` or `new` of whole saved multiplexes |
| `POST /api/stations/preview` | `configure` or `administer` | measure (and listen to, as station 0) a stream that is not in the multiplex, or stop with `{}` |

`sbr` (true or false) in the body of an add or a change asks for HE-AAC (SBR) on that station. It is off as shipped: the server never adds it, and refuses any other value. It is meant for about 32 to 80 kbit/s and has only been checked with software decoders. A station service that offers it says `"sbr_available": true` in its `report`; one that does not refuses the field.

`channel_mode` (`stereo`, `mono`, `joint_stereo`, `dual_mono` or `parametric_stereo`) in the body of an add or a change is passed to the service; any other value is refused. A station service says which ones it takes in `report.channel_modes`, per codec (`{"dab+": [...], "dab": [...]}`). Without that field the service takes no channel mode: a client must not send it, and the audio goes out as the service makes it (stereo). `report.outputs`, when a service writes it, names where ETI and EDI go (`eti_file`, `edi_file`, `eti_tcp_listen`, `edi_tcp_listen`, `edi_udp`, each a text or empty); without it they are not reported.

`encoder` (`""` for the general one of the service, `synwave` or `odr`) and `psy_model` (`""` for the encoder's own, `improved`, `classic` or `tuned`) in the body of an add or a change are passed to the service; any other value is refused. A station service with the choice says in its `report` which encoders are installed (`encoders`, `{"synwave": bool, "odr": bool}`), what each can do (`encoder_capabilities`, a list of `{id, name, installed, default, codecs: {"dab+" | "dab": {sample_rates_hz, channel_modes: {MODE: [kbit/s]}, sbr?}}, options: [{field, values, default, codecs}]}`), the general one (`encoder`) and, for each station, the one that codes it now (`encoder_in_use`). Without `encoders` a client must not send `encoder`, and without a `psy_model` option in the capabilities it must not send `psy_model`. When SYNWAVE-ENCODER is missing or keeps failing and ODR-AudioEnc takes over, the station has the alarm `ENCODER_FALLBACK`.

`tls_verify` (true or false) in the body of an add, a change or a preview switches the check of the certificate of the `https` addresses of that station; it is on unless false, and any other value is refused. A station service that offers it says `"tls_switch": true` in its `report`, and in `tls` of each station and of the preview what is checked: `verified`, `address_only` (HLS over https: only the written address is checked, not the ones the playlist names), `off` or `none`. An address whose certificate is bad gives the alarm `CERTIFICATE`.

`leveller` (`""` for the general one, `synwave` or `loudnorm`) in the body of an add or a change is passed to the service; its `loudness` still turns the levelling of the station on or off. The `report` says `leveller`, `levellers` (which can run), `loudness_target`, `files` (ETI and EDI), `leveller` and `leveller_in_use` of each station, and `languages`: every language code of ETSI TS 101 756 with its tag and English name, the number going in `language` of a station.

### Switches of the editor

Every function of the editor can be turned off: `edit` (add, change, remove, logos), `ensemble`, `order`, `setups` (saved multiplexes), `output` (starting it), `preview`, `listen`, `monitor`, `levels` (the fast level meters) and `network`. All are on as shipped, and work only where the station service is set up. The general leveller belongs to `edit` and the ETI and EDI files to `output`; stopping a file is never refused. `POST /api/stations/switches` takes one or more of them as true or false; they are kept in the data folder and in the backups, and the order is audited (`station.switches`). An order of a function that is off answers `INVALID_STATE` with `details.reason` `feature_off` and `details.feature`. Stopping the output, the monitor or the stream under test is never refused, and neither is a network order that only switches ZeroMQ or live changes off or takes every destination away. None of them reaches a transmitter.

## Audio points (`/api/audio`)

Meters and listening at chosen points of the audio path. The sound is heard by the client that asks for it.

| Route | Permission | What |
|---|---|---|
| `GET /api/audio` | `read` | `listen` (the switch) and `sources`: `station:N` with `stream`, `encoder_in`, `encoder_out`; `fm:N` and `dab:N` with `processor_in`, `processor_out`; each point says whether it is `simulated` |
| `GET /api/audio/meters?source=` | `read` | `peak_dbfs` and `rms_dbfs` (left, right) of each point of the source; null without sound |
| `GET /api/audio/listen?source=&point=` | `read` | 16 bit PCM, 48 kHz, stereo, while the session lasts; `X-Audio-Simulated` says which kind |
| `POST /api/audio/settings` `{"listen": bool}` | `configure` or `administer` | switches listening, off as shipped, kept in the data folder |

Real points are those of a station whose audio passes through the station service: `encoder_in` (after its loudness leveller) and, without a leveller, `stream`. The decoded output of the encoder and both sides of the audio processor are made up: a plain tune and figures, marked as such. A station with an external encoder has no points. A second `listen` of the same token or session ends the first; at most 8 clients listen at once (`BUSY`). The switches `levels` and `listen` of the multiplex editor hold here too.

## Level meters (`/api/levels`)

Levels often enough for a meter to move smoothly. Permission `read`. Not part of `/api/v1` nor of the OpenAPI contract yet.

| Request | What it does |
|---|---|
| `GET /api/levels?kinds=&ids=` | one look, in the usual envelope: `{"seq", "at", "meters": [...]}` |
| `GET /api/levels/stream?rate=25&kinds=&ids=` | server-sent events (`text/event-stream`), 1 to 30 looks a second (25 unless said) |

`kinds` and `ids` are lists separated by commas; without them everything comes. The token goes in `Authorization`, so a browser reads the stream with `fetch`, not with `EventSource`. The stream starts with `retry: 2000` and `event: hello` (`{"rate_hz"}`), then one `event: levels` each time, its `data` the same object as above without the envelope. It ends when the session ends; a client that does not read misses frames. At most `SYNWAVE_LEVEL_STREAMS` (16) are open at once; 0 switches the stream off (`UNSUPPORTED_CAPABILITY`, `level_stream_off`; when full `RESOURCE_EXHAUSTED`, `level_streams_full`).

Each meter:

| Field | Meaning |
|---|---|
| `id` | stable: `station:3`, `chain:1:0` (multiplex, sub-channel), `fm:1:audio`, `fm:1:mpx` |
| `kind` | `station`, `chain`, `fm_audio` or `mpx` |
| `label` | name to show, or null |
| `simulated` | true: a made up or software-chain figure, to be marked on screen. `station` levels are measured on the decoded audio (false); nothing is on air either way |
| `source_interval_ms` | how often the source measures anew (24 station, 500 chain, 33 simulated) |
| `peak_dbfs`, `rms_dbfs`, `hold_dbfs` | left and right, dBFS; null without a measurement |
| `clip` | left and right; null without a measurement |
| `silent` | true, false or null |
| `deviation_peak_hz`, `deviation_limit_hz`, `power_dbr` | `mpx` only |

A client draws at its own frame rate and moves between readings with a ballistics of its own (fast attack, slow release); a source of 500 ms stays coarse whatever the rate. The station meters follow the switch `levels` of the editor.

## Multiplex at a glance (`GET /api/mux-status`)

Permission `read`; read only. `{"origin": "SIMULATED", "measured_at", "stations", "chains", "outputs", "services", "host"}`.

- `stations`: `enabled`, `link` (`off`, `ok`, `unreachable`), `output`, `channel`, `chain_state`, `total` and `with_sound` (enabled stations), and `list` of `id`, `name`, `enabled`, `on_air`, `bitrate_kbps`, `sound` (true, false, null: not known), `rms_dbfs`, `alarms` (codes).
- `chains`: for each multiplex with a statistics file: `channel`, `link`, `state`, `ensemble`, `frames`, `alarms`, `total`, `with_sound`, `list` of `id`, `bitrate_kbps`, `sound`, `rms_dbfs`, and `edi_destinations` (`id`, `kind`, `packets`, `connected`).
- `outputs`: the ETI and EDI files the station service names and those of `SYNWAVE_OUTPUT_FILES`: `kind`, `name`, `bytes`, `bytes_per_s` (null until two readings), `age_ms`. An ETI(NI) file grows by 256 000 bytes a second.
- `services`: `unit`, `state` (`running`, `not_running`, `unknown`), `memory_bytes`, `cpu_percent` (100 is one core; null until two readings), from the control groups of systemd.
- `host`: `cpus`, `load_1m`, `memory_free_bytes`, `memory_total_bytes`.

## EDI reception (`/api/reception`)

Off unless `SYNWAVE_RECEPTION_URL` names the page of `python -m synwave_tools.reception --web` (SYNWAVE-TOOLS) on this computer.

| Request | Permission | What it does |
|---|---|---|
| `GET /api/reception` | `read` | `{"enabled", "link", "reading"}`; `link` is `off`, `ok`, `unreachable`, `refused` or `invalid`. `reading` holds `status`, `control`, `ensemble`, `frames`, `switches`, `services`, `issues`; the groups of the services are left out for who may only read |
| `POST /api/reception/switch` `{"name", "value", "sid"}` | `configure` or `administer` | `multicast`, `announce`, `read_labels` (true or false), `format` (`coded`, `pcm`), `send` (true or false, with the `sid` of a service). Needs the page started with `--web-control` (`reception_read_only` otherwise) |

## Pairing by QR and discovery (`/api/pairing`)

Two switches kept in the data folder: pairing is **off** and discovery is **on from the factory**; an administrator switches either. Neither gives anybody access: signing in is still needed.

| Request | Permission | What it does |
|---|---|---|
| `GET /api/pairing/settings` | administrator | `pairing`, `discovery`, `kept`, `cert_fingerprint`, `discovery_port`, `public_port` |
| `POST /api/pairing/settings` `{"pairing", "discovery"}` | administrator | switches one or both |
| `POST /api/pairing/code` `{"origin": "https://host:port"}` | administrator | `{"code", "expires_at", "origin", "cert_fingerprint"}`; a code works once and lives 5 minutes, 20 at most; `NOT_FOUND` while pairing is off |
| `GET /api/pairing/{code}` | none | `{"origin", "cert_fingerprint"}`, once; 10 tries a minute |

The QR holds this text, keys in alphabetical order; `cert` is 64 hex digits or empty:

```
synwave-pair:{"cert":"<sha256>","code":"<code>","origin":"https://host:port","v":1}
```

The app reads `GET /api/pairing/{code}` over HTTPS, pinned to `cert` when there is one, checks the answer agrees with the QR, keeps address and fingerprint and then signs in as always.

**Discovery.** While on, the server listens on UDP `SYNWAVE_DISCOVERY_PORT` (18546) and answers only addresses of the local network, at most 20 times a second. An app broadcasts `{"service":"synwave","v":1,"discover":"<16 to 32 lower-case hex digits>"}`; the answer to the sender is `{"service":"synwave","v":1,"reply":"<the digits>","name":"<host name>","port":443,"version":"x.y.z","cert":"<sha256 or empty>"}`; the address is the one it comes from. The answer is not proof of identity: the app shows the fingerprint or uses the QR.

## Remote control of the multiplexer (`/api/multiplex/control`)

For who may `configure` or `administer`. Off as shipped: `stations.mux_control` (`SYNWAVE_MUX_CONTROL=1`) and, for each multiplex, `SYNWAVE_MUX_CONTROL_ADDRESS` (and `_2` to `_4`), the `control_listen` of `synwave-muxd` on this computer, with `SYNWAVE_MUX_CONTROL_TOKEN_FILE` holding its `control_token`. With the chain service they are written `mux.control_listen` and `mux.control_token` in its settings. Software on a computer: nothing is transmitted.

`GET /api/multiplex/control?channel=1` (120 a minute): `enabled`, `channel`, `channels` (which have an address), `link` (`off`, `ok`, `unreachable`, `not_authorised`), `ensemble` (`label`, `mode` 1 to 4), `subchannels`, `services`, `reconfiguring`, `reconfigurations`, `multiplex_updates`, `multiplex_refused`.

`POST /api/multiplex/control` (60 a minute) takes `order`, `confirm` true, `channel` (1 when left out) and only the fields of the order:

| `order` | Fields |
|---|---|
| `label` | `label` (1 to 16, no quotes), `short_label` (up to 8), `sid` (hexadecimal; left out: the ensemble) |
| `programme_type` | `sid`, `code` (0 to 31, or null to end it) |
| `announcement` | `cluster` (1 to 255), `on`, and with `on` true `types` (`alarm`, `traffic`, `transport`, `warning`, `news`, `weather`, `event`, `special`, `programme`, `sport`, `finance`) and `subchannel` |
| `input` | `subchannel`, `on` |
| `destination` | `destination` (1 to 16), `on` |
| `reload`, `reconfigure` | none; the multiplexer reads its multiplex file, and announces a new organisation before changing to it |

The answer has `channel` and, for `reload` and `reconfigure`, `updated` and `reconfiguring`. Refusals: `details.reason` `feature_off`, `not_set_up`, `confirmation_required`, `order_not_accepted` (with `field`), `multiplexer_refused` (with `detail`, its own words), `not_answering`, `not_authorised`. Every order is written to the audit. Labels changed here last until the multiplex file changes or the multiplexer starts again.

## Level calibration of the RF analyzer

`GET /api/analyzer/calibration` (permission `read`) gives `{"calibration_profiles": {"enabled", "profile", "profiles", "draft", "status"}}` as SYNWAVE-RF-ANALYZER does. `POST /api/analyzer/calibration` (who tunes the receiver) takes one `action`: `enable` (`enabled`), `measure_level` (`reference_hz`, `reference_dbm`), `measure_frequency` (`reference_hz`, `method`), `save` (`name`, `antenna`, `attenuator_db`, `span_hz`; 5 000 000 unless said), `discard`, `select` (`profile` or null), `delete` (`name`). Refusals carry `details.reason`: `calibration_not_accepted`, `not_measured`, `calibration_not_saved`, `analyzer_without_calibration`. Off as the analyzer comes; readings in dBm appear beside dBFS only while a profile applies. Reception only.

## Encoder options of an audio source

A source of `multiplex.apply` also takes `psy_model` (`improved`, `classic`, `tuned`), `resample` (true or false, `file:` inputs) and `input_rate` (8000 to 192000, a raw file with `resample`), **only** when the chain service lists them in `source_fields` of its `apply` report; `GET /api/v1/dab/multiplex` repeats that list, and a field not listed is refused with `source_field_not_taken`. `audio_settings` of the chain reading carries them when the service writes them.

Further things, each **only** with its name in `source_fields`, all off unless written:

| `source_fields` | What a source may then carry |
|---|---|
| `test_input` | `input` or `input_backup` as `test:tone`, `test:tone:HZ` (20 to 20000), `test:sweep`, `test:noise` or `test:channels` |
| `input_backup` | `input_backup` (any input), `backup_after_s` (1 to 3600; 10 when left out) and `backup_return_s` (0 to 3600; 5) |
| `stereo_alarm_after_s` | `stereo_alarm_after_s` (0 to 3600; 0 is off): one side silent or the two in opposite phase |
| `packets` | `{subchannel, codec: "packets", packets: [{address, input}]}`: 1 to 16 addresses (1 to 1021), each `dir:FOLDER` inside the audio folder or `udp:ADDRESS:PORT` |

The chain reading then says `audio.level.stereo_fault` (`left_silent`, `right_silent`, `out_of_phase` or null) and `audio.backup` (`active`, `switches`). Users who only read are not told `input_backup` or the inputs of packet addresses.

## Single programme grid

One grid for what goes by the time of day: programme (names, texts, audio source, announcements), RDS preset and timed RDS texts, and output level, as
slots of a weekly calendar with holidays and as dated events. It is off from the factory, and while it is off nothing changes. It arms, enables and mutes
nothing. Simulation: nothing is sent to an encoder or a transmitter. With `SYNWAVE_DATA_DIR` it is kept in `grid.json`, and a backup carries it.

While it is on, **field by field**: what the grid sets goes before the programme timetable, the RDS timetable, the timed RDS messages and the level
timetable; what it does not set is left to them, so they work as before. A manual override of the programme, of the RDS timetable or of the level
timetable still goes before the grid. The licensed level limit always applies, and the level of the grid only lowers that of the settings. An
`audio_source` is shown and announced; it switches no audio input, as with the programme timetable.

| Route | Permission | Body and answer |
|---|---|---|
| `GET /api/grid` | `read` | `revision`, `grid`, `time_zone`, `now_utc`, `now_local`, `holiday`, `in_force` (`changes`, `sources`), `missing_presets`, `simulated` |
| `GET /api/grid/preview` | `read` | The changes of the next `days` (1 to 31, 7 by default) from `from` (UTC, now by default), at most 200 |
| `GET /api/grid/import` | `read` | `revision`, a `grid` made from the earlier timetables (off, not saved) and `left_out` with the reason of what it does not take |
| `POST /api/grid` | `configure` | `base_revision`, `grid`. Body up to 256 kB |

`grid`: `enabled`, `ramp_seconds` (0 to 600, the change of level while on air), `holidays`, `defaults`, `week` and `events`.

- A holiday is `date` (`YYYY-MM-DD`, or `MM-DD` for every year), `name` and `as`: the column of the week that day takes, 1 (Monday) to 7 (Sunday), or
  8 (its own, by default). A date with the year goes before a yearly one.
- A `week` slot is `id`, `name`, `enabled`, `priority` (0 to 9), `days` (1 to 7, and 8 for holidays), `start`, `end` (`24:00` is the end of the day; an
  end before the start is on the next day, and the slot belongs to the day it starts) and `changes`.
- An event is `id`, `name`, `enabled`, `priority`, `start`, `end` (`YYYY-MM-DDTHH:MM`, at most 31 days) and `changes`.
- `changes` and `defaults`: `service_label`, `short_label`, `radiotext`, `dls`, `audio_source`, `announcements` (as in the programme), `rds_preset` (a
  saved preset), `rds_ps` and `rds_radiotext` (timed texts, before data sources, the programme and the fixed text) and `level_db` (-60 to 0, not above
  the licensed limit).

Order for each field: `defaults`, then the week, then the events; within each, the higher priority, then the first of the list. Times are those of the
station: the `time_zone` of the programme timetable.

The programme in force and its preview show the fields of the grid with the source `grid:<id>`. In the RDS answer `active` names the preset of the grid
with the reason `week`, `date` or `default`. A change of the grid is announced (`GRID_CHANGED`, `revision`) and audited (`grid.write`).

## Output level timetable

The output level of `fm.1` by time of day. It only lowers: the level in force is the least of the level setting `fm.1.level_db`, the licensed limit of the
administrator and the scheduled level. It switches no RF on, writes no setting and leaves mute, faults and protections as they are. It is off from the
factory. Without a synchronised clock the level in force stays. Every change of level is audited (`power.level`) and announced (`POWER_LEVEL_CHANGED`).

A level asked for by hand above the licensed limit is refused, not cut: writing `fm.<channel>.level_db` above `max_level_db`, or going back to such a
value, answers `INVALID_STATE` with `details.reason` `above_licensed_limit`, `details.licensed_limit_db` and the refused settings in `details.errors`;
nothing of the change is applied. A level written before the limit was lowered stays written, and the output is held at the limit.

Simulation: the level is that of the simulated output. No transmitter is commanded, and the real chain has no command to change the level with the RF on
(the level setting is applied with the RF off).

| Route | Permission | Body and answer |
|---|---|---|
| `GET /api/power/timetable` | `read` | `revision`, `timetable`, `max_level_db`, `configured_level_db`, `level_db` (in force), `target_level_db`, `reason` (`off`, `week`, `date`, `override`, `default`, `grid`, `clock`), `ramping`, `on_air`, `clock`, `simulated` |
| `POST /api/power/timetable` | `configure` | `base_revision`, `timetable` |
| `POST /api/power/limit` | `level_ceiling` | `base_revision`, `max_level_db` (-60 to 0, or null) |

`timetable`: `enabled`, `week` and `dates` (slots of `enabled`, `level_db`, `from`, `to`, `priority` and `days` 1 Monday to 7 Sunday, or `date`),
`default_level_db`, `override_level_db`, `override_until` (`YYYY-MM-DDTHH:MM` of the station) and `ramp_seconds` (0 to 600). A dated slot goes before the
week, then the higher priority; an end before the start goes past midnight; the override goes before all. A level above the limit is refused.
