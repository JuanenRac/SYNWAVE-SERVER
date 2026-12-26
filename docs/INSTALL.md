# Installing SYNWAVE-SERVER

Needs Node.js 22.13 or newer (the database is the SQLite that Node.js carries; no other package is needed). The subsystem behind the server is simulated: nothing transmits.

## On a development computer

```bash
npm ci
npm run build
npm start
```

It listens on `http://127.0.0.1:8470` with no user and no broker: only `GET /api/health` and `GET /api/info` answer. To sign in, make a security file (see [API.md](API.md), "Users") and name it in `SYNWAVE_SECURITY_FILE`; for users with a password and a state that outlives a restart also set `SYNWAVE_DATA_DIR`. All settings are in [CONFIGURATION.md](CONFIGURATION.md).

## On a compute module (Linux arm64)

`tools/install_cm5.py` of SYNWAVE-OS installs the server and Studio from **signed** packages: it prints a plan unless `--apply` is given. No signed release has been published yet; the release pages hold packages without a signature, which the installer and the updates refuse. See SYNWAVE-INFRA for signing, checking and backing up an installed machine.

The server package also holds `dist/hmi-bridge.mjs`, the link with the screen over USB ([HMI_USB](HMI_USB.md)). It needs a service of its own, which the installer does not set up yet.
