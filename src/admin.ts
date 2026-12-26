// =============================================================================
// SYNWAVE - src/admin.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Signing in, the account of whoever asks, users and backups. They are apart
// from /api/v1: they are about the machine and its users, not about the radio.
// No password, code, passphrase or token is written to the audit or the log.
import express, { type Request, type Response, type Router } from "express";
import { refuse } from "./accounts.ts";
import type { Api } from "./api.ts";
import { makeBackup, readBackup, restoreBackup } from "./backup.ts";
import { ApiError } from "./errors.ts";
import { identify, ACTIONS, type Identity } from "./security.ts";
import { ROLES } from "./shared.ts";

interface Call {
  identity: Identity;
  token: string;
  fields: Record<string, unknown>;
  param: string;
  address: string;
}

export function adminRoutes(api: Api): Router {
  const router = express.Router();
  const accounts = api.accounts;
  const small = express.json({ limit: "4kb" });
  const large = express.json({ limit: "8mb" });

  const record = (identity: { actor: string; role: string }, action: string, target: string, outcome: string) =>
    api.system.record({ actor: identity.actor, role: identity.role, action, target, outcome });

  const read = (parser: typeof small, request: Request, response: Response) =>
    new Promise<Record<string, unknown>>((done, fail) => parser(request, response, (error?: unknown) => {
      if (error) fail(new ApiError((error as { status?: number }).status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_SCHEMA"));
      else done(typeof request.body === "object" && request.body !== null ? (request.body as Record<string, unknown>) : {});
    }));

  const send = async (response: Response, run: () => unknown) => {
    let answer;
    try {
      answer = api.reply(await run());
    } catch (thrown) {
      answer = api.refusal(thrown);
    }
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };

  /** A route for somebody who is signed in; every POST is written to the audit. */
  const route = (method: "get" | "post", path: string, action: string, who: "anyone" | "user" | "administrator",
    run: (call: Call) => unknown, parser = small) => {
    router[method](path, (request: Request, response: Response) => void send(response, async () => {
      const address = api.clientAddress(request);
      // A PIN session of the screen reaches none of these routes except closing itself.
      const identity = api.authenticate(address, request.headers.authorization, false, action === "auth.logout");
      const token = (request.headers.authorization ?? "").slice("Bearer ".length);
      const param = String(request.params.name ?? "");
      const target = param || "account";
      try {
        if (who === "administrator" && (identity.role !== "administrator" || identity.panel === true)) throw new ApiError("PERMISSION_DENIED");
        // A token of the security file has no account of its own to change.
        if (who === "user" && accounts.session(token) === null) throw refuse("INVALID_STATE", "not_a_user");
        const fields = method === "post" ? await read(parser, request, response) : {};
        const result = await run({ identity, token, fields, param, address });
        if (method === "post") record(identity, action, param || String(fields.name ?? target), "ACCEPTED");
        return result;
      } catch (thrown) {
        if (method === "post") {
          const refused = thrown as ApiError;
          record(identity, action, target, String(refused.details?.reason ?? refused.code ?? "INTERNAL_FAULT"));
        }
        throw thrown;
      }
    }));
  };

  const confirmed = (fields: Record<string, unknown>) => {
    if (fields.confirm !== true) throw refuse("INVALID_SCHEMA", "confirmation_missing");
  };

  router.post("/auth/login", (request: Request, response: Response) => void send(response, async () => {
    const fields = await read(small, request, response);
    // The name is written to the audit only when it has the shape of one.
    const name = typeof fields.user === "string" && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(fields.user) ? fields.user : "?";
    try {
      const session = await accounts.login(api.clientAddress(request), fields.user, fields.password, fields.code);
      record(session.identity, "auth.login", "account", "ACCEPTED");
      const left = session.recoveryLeft;
      if (left !== undefined) record(session.identity, "auth.recovery_code_used", "account", "ACCEPTED");
      return {
        token: session.token, expires_at: session.expiresAt, actor: session.identity.actor, role: session.identity.role,
        ...(left === undefined ? {} : { recovery_codes_left: left }),
      };
    } catch (thrown) {
      const reason = String((thrown as ApiError).details?.reason ?? "INTERNAL_FAULT");
      // Asking for the code is not a failure, and held back attempts would only fill the audit.
      if (reason !== "code_required" && reason !== "too_many_attempts") record({ actor: name, role: "none" }, "auth.login", "account", reason);
      throw thrown;
    }
  }));

  /**
   * What the screen of the equipment needs to know before anybody signs in: whether PINs are on, after how long without
   * anybody a session ends and whether the unit was ever set up (a user, or a setting written).
   */
  router.get("/auth/panel", (request: Request, response: Response) => void send(response, () => {
    api.authenticate(api.clientAddress(request), request.headers.authorization, false, true);
    const { panelPin, panelArm, panelSessionMs } = api.system.config;
    return {
      pin: panelPin, arm: panelPin && panelArm, idle_s: panelSessionMs / 1000,
      commissioned: accounts.list().length > 0 || api.system.generation > 0,
    };
  }));

  /** The screen says that the person signed in is still there. It is not written to the audit. */
  router.post("/auth/pin-touch", (request: Request, response: Response) => void send(response, () => {
    const address = api.clientAddress(request);
    api.authenticate(address, request.headers.authorization, false, true);
    const token = (request.headers.authorization ?? "").slice("Bearer ".length);
    if (!accounts.touch(token)) throw new ApiError("PERMISSION_DENIED");
    return { idle_s: api.system.config.panelSessionMs / 1000 };
  }));

  /** The screen of the equipment signs a person in: it brings its own token, the person their name and PIN. */
  router.post("/auth/pin-login", (request: Request, response: Response) => void send(response, async () => {
    const address = api.clientAddress(request);
    const screen = api.authenticate(address, request.headers.authorization);
    if (identify(api.security, request.headers.authorization) === null || !api.security.permissions.read.includes(screen.role)) {
      throw new ApiError("PERMISSION_DENIED");
    }
    const fields = await read(small, request, response);
    const name = typeof fields.user === "string" && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(fields.user) ? fields.user : "?";
    try {
      const session = await accounts.pinLogin(address, fields.user, fields.pin);
      record(session.identity, "auth.pin_login", screen.actor, "ACCEPTED");
      return { token: session.token, expires_at: session.expiresAt, actor: session.identity.actor, role: session.identity.role };
    } catch (thrown) {
      const reason = String((thrown as ApiError).details?.reason ?? "INTERNAL_FAULT");
      if (reason !== "too_many_attempts") record({ actor: name, role: "none" }, "auth.pin_login", screen.actor, reason);
      throw thrown;
    }
  }));
  route("post", "/auth/pin", "auth.pin", "user", async ({ identity, fields }) => {
    await accounts.setPin(identity.actor, fields.password, fields.pin);
    return {};
  });

  route("post", "/auth/logout", "auth.logout", "anyone", ({ token }) => {
    accounts.logout(token);
    return {};
  });
  route("get", "/auth/account", "auth.account", "anyone", ({ identity, token }) => {
    const session = accounts.session(token) !== null;
    return {
      actor: identity.actor, role: identity.role, kind: session ? "user" : "token",
      two_factor: session && accounts.twoFactor(identity.actor),
      recovery_codes_left: session ? accounts.recoveryLeft(identity.actor) : 0,
    };
  });
  route("post", "/auth/password", "auth.password", "user", async ({ identity, token, fields }) => {
    await accounts.changePassword(identity.actor, fields.current, fields.password, token);
    return {};
  });
  route("post", "/auth/two-factor/start", "auth.two_factor_start", "user", ({ identity, fields }) => accounts.startTwoFactor(identity.actor, fields.password));
  route("post", "/auth/two-factor/confirm", "auth.two_factor_on", "user", ({ identity, token, fields }) => {
    return { recovery_codes: accounts.confirmTwoFactor(identity.actor, fields.code, token) };
  });
  route("post", "/auth/two-factor/recovery", "auth.recovery_codes_renew", "user", async ({ identity, fields }) =>
    ({ recovery_codes: await accounts.renewRecovery(identity.actor, fields.password) }));
  route("post", "/auth/two-factor/off", "auth.two_factor_off", "user", async ({ identity, fields }) => {
    await accounts.stopTwoFactor(identity.actor, fields.password);
    return {};
  });

  route("get", "/auth/sessions", "auth.sessions", "user", ({ identity, token }) => ({ sessions: accounts.openSessions(token, identity.actor) }));
  route("post", "/auth/sessions/close", "auth.sessions_close", "user", ({ identity, token, fields }) => {
    const closed = accounts.closeOwn(identity.actor, token, fields.id, fields.others);
    return { closed, sessions: accounts.openSessions(token, identity.actor) };
  });
  route("get", "/admin/sessions", "session.view", "administrator", ({ token }) => ({ sessions: accounts.openSessions(token) }));

  /** What each role may do, who has it and what a client may change (roles.ts). */
  const roles = () => {
    const people = [
      ...accounts.list().map((user) => ({ actor: user.name, role: user.role, kind: "user", disabled: user.disabled })),
      ...api.security.users.map((user) => ({ actor: user.actor, role: user.role, kind: "token", disabled: false })),
    ];
    return {
      ...api.roles.view(),
      actions: ACTIONS,
      roles: ROLES.map((role) => ({
        role,
        permissions: ACTIONS.filter((action) => api.security.permissions[action].includes(role)),
        users: people.filter((person) => person.role === role).map(({ role: _role, ...person }) => person),
      })),
    };
  };
  route("get", "/admin/roles", "role.view", "administrator", roles);
  route("post", "/admin/roles", "role.change", "administrator", ({ identity, fields }) => {
    confirmed(fields);
    for (const change of api.roles.change(fields.permissions)) {
      api.system.record({
        actor: identity.actor, role: identity.role, action: "role.permission", target: change.action, outcome: "ACCEPTED",
        reason: `${change.from.join(",") || "nobody"} -> ${change.to.join(",") || "nobody"}`,
      });
    }
    return roles();
  });

  const users = () => ({ available: accounts.available, users: accounts.list() });
  route("get", "/admin/users", "user.view", "administrator", users);
  route("post", "/admin/users", "user.create", "administrator", async ({ fields }) => {
    await accounts.create(fields.name, fields.role, fields.password);
    return users();
  });
  route("post", "/admin/users/:name", "user.change", "administrator", async ({ identity, param, fields }) => {
    await accounts.change(identity.actor, param, fields);
    return users();
  });
  route("post", "/admin/users/:name/sign-out", "user.sign_out", "administrator", ({ identity, param }) => {
    accounts.signOut(identity.actor, param);
    return users();
  });
  route("post", "/admin/users/:name/delete", "user.delete", "administrator", ({ identity, param, fields }) => {
    confirmed(fields);
    accounts.remove(identity.actor, param);
    api.system.preferences.forget(param);
    return users();
  });

  route("post", "/admin/backup", "backup.create", "administrator", ({ fields }) => makeBackup(api.system, accounts, fields.passphrase));
  route("get", "/admin/backup/schedule", "backup.view", "administrator", () => api.backups.view());
  /** The rehearsal of a restore: the backup is opened and checked, and nothing changes. */
  route("post", "/admin/backup/verify", "backup.verify", "administrator", async ({ fields }) => {
    const content = await readBackup(fields.passphrase, fields.backup);
    return {
      valid: true, config_generation: content.state.generation, users: content.users.length,
      alarms: content.state.alarms.length, audit_entries: content.state.audit.length,
      server_settings: Object.keys(content.serverSettings ?? {}).length,
    };
  }, large);
  route("post", "/admin/backup/restore", "backup.restore", "administrator", async ({ fields }) => {
    confirmed(fields);
    const tokenAdministrator = api.security.users.some((user) => user.role === "administrator");
    const left = await restoreBackup(api.system, accounts, fields.passphrase, fields.backup, tokenAdministrator);
    return {
      config_generation: api.system.generation,
      restart_pending: api.system.serverSettings?.view().restart_pending ?? false,
      ...(left.length === 0 ? {} : { settings_left_out: left }),
    };
  }, large);

  return router;
}
