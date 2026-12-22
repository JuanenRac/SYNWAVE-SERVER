# Changelog

All notable changes to this project are documented here.

## [Unreleased]

### Added

- First server on the contracts of SYNWAVE-CORE, over a simulated subsystem: state, telemetry with quality and freshness, alarms that acknowledging does not clear, events with a sequence, audit and a configuration transaction with idempotency, commit guards and readback. It never arms and no route leads to transmission.
- Roles viewer, operator, engineer, service and administrator with explicit lists of actions, tokens from a file outside the repository stored as digests, and nobody allowed in without it.
- Draft API, its own error catalogue, WebSocket messages and MQTT topics, described in `docs/API.md`.
- Copies of the schemas and conformance vectors of SYNWAVE-CORE in `schemas/`, with `tools/sync_contracts.py` and a test against editing them here.
- Settings for the security file, simulator control, sampling, freshness, deadlines, failed authentications and web origins.
- `GET /api/v1/me`: the user, the role and the permissions of the caller, with the lists of the security file applied.
- A copy of the OpenAPI contract of SYNWAVE-CORE in `schemas/synwave-server.yaml`, kept by `tools/sync_contracts.py`, and `tests/openapi.test.ts`: it fails when a route of the server is not in the contract or the other way round, when a permission, a command action or an error code differs, when a refusal is not documented, and when any route could arm or transmit.
- `Api.routeTable()` lists the routes as they are answered.
- A copy of the AsyncAPI contract of SYNWAVE-CORE in `schemas/synwave-server-async.yaml`, kept by `tools/sync_contracts.py`, and `tests/asyncapi.test.ts`: it fails when a topic, its quality of service or its retention, a message type of the WebSocket or a field of a message differs from what the server sends, and when the server would subscribe to anything.

### Known limits

- Everything is in memory: a restart forgets the configuration, the latched faults and the audit.
- The freshness limit is a value for the simulator. Nothing has run on SYNWAVE hardware.

### Changed

- READMEs regenerated from the shared source.
- The name and e-mail of the author are now in the file headers and in an author section of the README in the eight languages.
- README (eight languages): SYNWAVE-UPDATER added to the related repositories.
- The project manifest now declares `evidence: simulator`, matching what the API reports: the tests inject faults through the simulated subsystem (critical fault mutes, lost link makes readings stale, faulty sensor gives no value, configuration transactions with readback). Nothing has run on SYNWAVE hardware; maturity stays scaffolding.
- The workflows use the newer pinned versions of the actions they call.

## [0.0.1]

- Repository skeleton: TypeScript server with health and information endpoints, WebSocket status, optional MQTT status (off by default); tests.
