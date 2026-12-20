// =============================================================================
// SYNWAVE - src/errors.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The error catalogue of the API (draft). It is separate from the ABI codes of
// the hardware and software contract in contract.ts.

export const API_ERRORS = {
  INVALID_SCHEMA: { http: 400, retryable: false, message: "The request does not match its schema." },
  PAYLOAD_TOO_LARGE: { http: 413, retryable: false, message: "The request is too large." },
  UNAUTHENTICATED: { http: 401, retryable: false, message: "Authentication is required." },
  PERMISSION_DENIED: { http: 403, retryable: false, message: "This role may not do that." },
  NOT_FOUND: { http: 404, retryable: false, message: "There is no such resource." },
  STALE_REVISION: { http: 409, retryable: false, message: "The request was built on an older configuration." },
  STALE_COMMAND: { http: 409, retryable: false, message: "The time of the command is outside the accepted window." },
  ID_CONFLICT: { http: 409, retryable: false, message: "This identifier was already used for something else." },
  INVALID_STATE: { http: 409, retryable: false, message: "The current state does not allow it." },
  INCOMPATIBLE_HARDWARE: { http: 422, retryable: false, message: "The validation did not pass." },
  INTERLOCK_OPEN: { http: 423, retryable: true, message: "A safety condition does not hold." },
  RESOURCE_EXHAUSTED: { http: 429, retryable: true, message: "The server cannot take more of these now." },
  RATE_LIMITED: { http: 429, retryable: true, message: "Too many failed attempts; wait." },
  BUSY: { http: 503, retryable: true, message: "The subsystem is not answering." },
  INTERNAL_FAULT: { http: 500, retryable: false, message: "Internal fault." },
} as const;

export type ApiErrorCode = keyof typeof API_ERRORS;

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  /** Safe to show: never credentials or internals. */
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ApiErrorCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? API_ERRORS[code].message);
    this.code = code;
    this.details = details;
  }
}
