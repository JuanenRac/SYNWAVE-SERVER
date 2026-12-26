# Testing SYNWAVE-SERVER

```bash
npm ci
npm run typecheck
npm run build
npm test
```

| Files in `tests/` | What they cover |
|---|---|
| `api`, `app`, `contract`, `contract-edges`, `query-digits` | routes, permissions, input checks |
| `openapi`, `asyncapi` | agreement with the contracts copied from SYNWAVE-CORE |
| `contract` | the shared lists of states, codes and permissions are the copied file of SYNWAVE-CORE and no source writes one again |
| `transactions`, `transaction-gaps`, `limits-strict` | configuration transactions and limits |
| `grid`, `programme`, `power-timetable`, `rds-modes` | the single grid over the programme, the RDS and the output level, and the earlier timetables |
| `admin`, `recovery`, `security-config-edges` | users, one-time and recovery codes, security file |
| `protections`, `fuzz` | limits of sign-ins, sessions and channels, headers; random input with a fixed seed |
| `hmi-bridge`, `hmi-screen` | the USB link with the screen against a real server; the second builds the screen's end from SYNWAVE-HMI and runs the built bridge over a pseudo terminal (`SYNWAVE_HMI_SCREEN`, workflow `hmi-link.yml`) |
| `mute-confirmation`, `failures`, `maintenance`, `update` | request to mute, failures, administration, updates |

SYNWAVE-TEST also checks a built server from outside. All of it uses the simulated subsystem; updates are tested on throwaway folders, not on an installed machine.
