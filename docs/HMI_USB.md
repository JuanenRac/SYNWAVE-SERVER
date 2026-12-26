# The screen over USB (`hmi-bridge`)

`dist/hmi-bridge.mjs` is this computer's end of the USB link with the screen of the equipment ([SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)). It is a program of its own beside the server and talks to it over plain HTTP on `127.0.0.1`, so that users, roles, confirmations, the audit and the switches are those of any other client. **Off as shipped.** Tested on a PC against the screen's own protocol code over a pseudo terminal; not tried on a compute module.

The frames and the messages 1 to 12 are those of `docs/USB_PROTOCOL.md` of SYNWAVE-HMI. This bridge does the work of the `synwave-hmi-link` program of that repository, against the same screen: **run one of the two, never both** on a port.

## Running it

```bash
SYNWAVE_HMI_USB=1 SYNWAVE_HMI_TOKEN_FILE=/path/hmi.token node dist/hmi-bridge.mjs
```

On a PC without `systemd`, Windows included, one command starts the server (simulated subsystem, this computer only) and the bridge, with a token made for that run:

```bash
npm ci
npm run build
node tools/run_pc.mjs          # or: node tools/run_pc.mjs COM4
```

## Settings

| Variable | As shipped | Meaning |
|---|---|---|
| `SYNWAVE_HMI_USB` | 0 | 1 runs the link |
| `SYNWAVE_HMI_PORT` | `auto` | `auto`, a `/dev` path or `COMn` |
| `SYNWAVE_HMI_SERVER` | `http://127.0.0.1:$SYNWAVE_PORT` | only an address of `127.0.0.1` is taken |
| `SYNWAVE_HMI_TOKEN_FILE` | `$CREDENTIALS_DIRECTORY/hmi.token` | file that holds only the token of the bridge |
| `SYNWAVE_HMI_POLL_MS` | 1000 | how often the server is read, 200 to 2000 |
| `SYNWAVE_HMI_MUTE` | 1 | 0: a mute from the screen is answered as failed |
| `SYNWAVE_HMI_API` | 1 | requests of the screen to the API; 0 switches them off |
| `SYNWAVE_HMI_API_TOKEN` | 1 | with the API on: a request or subscription of the screen without a person signed in goes with the token of the bridge; 0: it goes without one and is refused |
| `SYNWAVE_HMI_LIVE` | 0 | 1: events, telemetry and levels pushed to the screen |
| `SYNWAVE_HMI_PHONE` | 0 | 1: phones may be paired with the screen |
| `SYNWAVE_HMI_PHONE_CONTROL` | 1 | 0: a paired phone reads, signs in and switches the RF off, and nothing else |
| `SYNWAVE_HMI_PHONE_WINDOW_S` | 120 | how long pairing stays open when the screen does not say, 30 to 600 |
| `SYNWAVE_HMI_PHONE_FILE` | `$STATE_DIRECTORY/phones.json` | where the paired phones are kept; with neither, they are forgotten when the program ends |
| `SYNWAVE_HMI_PANEL_CONFIG` | 0 | 1: sends `CONFIG` to the screen |
| `SYNWAVE_HMI_LED_ENABLED`, `_LED_BRIGHTNESS`, `_LED_MAX_CURRENT_MA`, `_LED_REPORT`, `_SESSION_IDLE_S` | 1, 64, 400, 1, 0 | what `CONFIG` carries |

**Port.** `auto` takes `/dev/synwave-hmi` when a `udev` rule made it, else the only serial port with USB vendor `303a` and product `1001`. With two such devices nothing is opened. On Linux the port is set with `stty` (raw, no hang-up on close, so that closing does not reset the screen); on Windows a PowerShell process relays the COM port. A screen silent for 3 s makes the port be opened again, waiting 1 to 30 s.

**The token.** A token of the security file whose role may read and mute (`operator`), marked `"panel": true`: with `SYNWAVE_PANEL_PIN=1` the server then lets it read and mute only, and the screen uses it to sign a person in with their PIN. The bridge uses it for the state, the lists and the mute. With `SYNWAVE_HMI_API=1` it also goes with what the screen asks while nobody is signed in, so that the screen holds no server address nor token: the server decides what that token may do, as for a screen on the network. With `SYNWAVE_PANEL_PIN=0` (as shipped) the screen built into the equipment asks for no user and no PIN: a `"panel": true` token used from this computer may also programme and configure (multiplex, stations, RDS, timetables and settings), whatever its role; arming, the output ceiling, accounts, updates and factory orders stay with the role, and what stops or changes the air is still confirmed on the screen. From another computer the token keeps what its role says. It is never sent to the screen and never used for a paired phone; `SYNWAVE_HMI_API_TOKEN=0` keeps it from the requests of the screen.

## What works with the screen of today

* `STATE` on every change and every second, with a heartbeat; `UNKNOWN` without a token, a server or fresh readings. `"simulated": true` is added while the readings are those of the simulator.
* The lists of stations, inputs and alarms (`VIEW`, `PAGE_REQ`, `PAGE`).
* The mute button: `POST /api/v1/rf/inhibit` as any client, written to the audit; `completed` only once the server says the mute was confirmed by a reading. Without a server it is `failed`: use the physical button. It goes through the server, not to the supervisor directly as SYNWAVE-HMI proposes, so that it has its permission and its audit line.
* `CONFIG` and `LED_STATE`, for a screen that has them.

## Additions to the protocol

For a screen that shows and changes everything over the cable. They are numbered from 32, a screen that does not know them never sends them and drops them, and `HELLO_ACK` says which are on: `{"protocol":1,"api":1,"token":1,"live":1}` (`token`: the screen needs none of its own). SYNWAVE-HMI reads and writes all its pages with them while its data source is the USB link.

| Type | Number | Direction | Payload |
|---|---:|---|---|
| `API_REQUEST` | 32 | screen to computer | `{"method":"GET"\|"POST","path":"/api/...","authorization":"Bearer ...","body":"text","more":false}` |
| `API_RESPONSE` | 33 | computer to screen | `{"status":200,"part":0,"more":true,"body":"text"}`, or `{"status":0,"error":"..."}` |
| `SUBSCRIBE` | 34 | screen to computer | `{"topic":"events"\|"levels"\|"none","authorization":"Bearer ...","rate":5}` |
| `LIVE` | 35 | computer to screen | `{"part":0,"more":false,"data":"text"}`, or `{"ended":"..."}` |

The command identifier of the frame names the request or the subscription.

* A request is what the screen would send over the network, with the session of the person signed in or, without one, no `authorization`: the server decides. A long body is split over several frames with the same identifier; only the first carries `method`, `path` and `authorization`, and all but the last say `more`. An identifier is used once in a session, so an order is never sent twice; after a new greeting nothing asked before is answered.
* Only paths under `/api/` that are not a stream, only text answers (JSON, CSV), a body of at most 256 kB, an answer of at most 1 MB and 4 requests at a time. Errors: `off`, `bad_request`, `path_not_allowed`, `busy`, `too_large`, `not_text`, `server_unreachable` (an order may or may not have been done: read the state) and `held_back`.
* After four refused sign-ins in a minute the bridge stops passing requests on (`held_back`), except mute and stop: the server counts them against this computer's own address.
* `events` carries the messages of `/ws` (snapshot, events, telemetry) and `levels` those of `/api/levels/stream`, at 1 to 10 a second. The server checks the token and ends the channel with the session. What the screen does not take in time is left out, whole messages at a time; the state and the heartbeat go first.

## Phones paired with the screen

A phone reaches this computer through the Wi-Fi of the screen; the screen only carries the bytes (messages 36 to 40) and the encrypted channel ends here. The contract is `docs/PHONE_LINK.md` of SYNWAVE-CORE. Pairing is opened at the screen, a paired phone is revoked there, and the person still signs in: the server decides what each request may do. A request of a phone is passed to the server as those of the screen are, with the token of that person, under the same hold on refused sign-ins. The file of the paired phones holds their keys, not encrypted, readable by its owner only. Tried with tests on a PC only, not with a screen, a radio or a phone.

Audit lines do not say whether an order came over USB or over the network, except `screen` for a PIN session.

## Listening

With the API on, `HELLO_ACK` also says `"audio":1`. The screen sends `AUDIO_LISTEN` (45) `{"source","point","authorization"?}` (an empty source stops); the computer asks `/api/audio/listen`, so the server decides, and answers with `AUDIO_DATA` (46) `{"d": base64}`, 80 ms of 16 kHz, one channel, 16 bit PCM (about 44 kB each second on the cable), and `AUDIO_END` (47) `{"reason"}`. The audio gives way to the rest: a piece that cannot go soon is dropped. Not measured on a display.
