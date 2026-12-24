# Security design of SYNWAVE-SERVER

To report a vulnerability see [SECURITY.md](../SECURITY.md). Nothing here has had an external security review.

- **Deny by default.** No built-in user or password. Without a security file only health and information answer.
- **Roles.** Each action has its own list of roles; none inherits from another ([API.md](API.md)). The server checks every request, whatever a client shows.
- **Secrets.** Tokens are kept as SHA-256 digests, passwords as salted scrypt hashes, one-time code secrets encrypted, recovery codes as digests. Backups are encrypted with a passphrase and leave out the security file, the key file and sessions.
- **Notices.** The webhook, syslog, e-mail and Telegram channels are off until configured on the unit, never by the API. Their secrets come from the environment or a file and are never logged or answered; outside this computer each channel is encrypted. They only send.
- **Guessing.** Failed tokens, passwords and one-time codes are limited per minute, and failed sign-ins also per address over all names.
- **Sessions.** An account has a limit of its own, so signing in over and over ends its sessions and not those of others. An open `/ws` channel ends with its session. A user sees and closes their own sessions, and an administrator can end those of another user.
- **Answers.** Every answer carries headers against sniffing, framing, referrers and caching. Nothing but health and information is readable without a token, so the `Host` of a request is not checked.
- **Transport.** The server speaks plain HTTP and listens on this computer only. From the network it goes behind a TLS proxy (SYNWAVE-OS has one for Studio).
- **Radio.** Nothing is ever transmitted. Arm and activate go only to the simulated supervisor of SYNWAVE-CONTROL, are off by default, need the role that holds `arm` and `transmit`, take two requests and are sent once: nothing arms or activates by itself. Stop and mute are always available. No order is reported as done until readings confirm it.
- **Updates.** Off by default; a package needs an Ed25519 signature over component, version and SHA-256, checked with a key set on the machine, and may hold plain files only. An order takes two requests from the same account, of the role `service` or `administrator`, and starts only with the mute confirmed and the transmitter disarmed. The agent runs apart from the server and returns to the previous version when the new one does not answer.
- **Audit.** Orders and administration are recorded; with a data folder the audit outlives a restart: every line goes to a database before the answer leaves, and a changed or removed line shows in the check of its chain.
