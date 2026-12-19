# SYNWAVE-SERVER architecture

The server of SYNWAVE: the single point that clients talk to for API, state and orchestration.

It offers HTTP, WebSocket and MQTT, takes its contracts from SYNWAVE-CORE and never touches the hardware directly. Studio, the apps and the SDK depend on it, not the other way round.

Flow: Clients (Studio, apps, SDK) -> SYNWAVE-SERVER (HTTP, WebSocket, MQTT) -> Services (control and signal chain).

## Today

A minimal TypeScript server: health and information endpoints, a WebSocket status channel, an optional MQTT publisher that is off by default, and tests. It listens on the local computer only.

![Architecture](../images/architecture.svg)
