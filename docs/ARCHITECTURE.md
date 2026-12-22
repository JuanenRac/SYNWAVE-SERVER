# SYNWAVE-SERVER architecture

The server of SYNWAVE: the single point that clients talk to for API, state and orchestration.

It offers HTTP, WebSocket and MQTT, takes its contracts from SYNWAVE-CORE and never touches the hardware directly. Studio, the apps and the SDK depend on it, not the other way round.

Flow: Clients (Studio, apps, SDK) -> SYNWAVE-SERVER (HTTP, WebSocket, MQTT) -> Services (control and signal chain).

## Today

A first TypeScript server over a simulated subsystem: state, telemetry with quality and freshness, alarms, events, configuration transactions and five user roles, with tests. It tells each caller who they are and what the role allows, and tests fail when a route, a permission, an error code or a message differs from the OpenAPI and AsyncAPI contracts of SYNWAVE-CORE. Nobody can log in until a user file is given, it listens on the local computer only and no request can make it transmit. The draft API is in docs/API.md.

![Architecture](../images/architecture.svg)
