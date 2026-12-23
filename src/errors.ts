// =============================================================================
// SYNWAVE - src/errors.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The error catalogue of the API (draft): the codes, their HTTP status and retry rule are the single list of SYNWAVE-CORE
// (shared.ts); only the text shown with each one is written here. It is separate from the ABI codes of the hardware and
// software contract.
import { API_ANSWERS, API_ERROR_CODES, type ApiErrorCode } from "./shared.ts";

export type { ApiErrorCode } from "./shared.ts";

const MESSAGES: Record<ApiErrorCode, string> = {
  INVALID_SCHEMA: "The request does not match its schema.",
  UNAUTHENTICATED: "Authentication is required.",
  PERMISSION_DENIED: "This role may not do that.",
  LICENSE_DENIED: "The licence does not allow it.",
  NOT_FOUND: "There is no such resource.",
  STALE_REVISION: "The request was built on an older configuration.",
  STALE_COMMAND: "The time of the command is outside the accepted window.",
  ID_CONFLICT: "This identifier was already used for something else.",
  INVALID_STATE: "The current state does not allow it.",
  EXPIRED: "The time for it ran out; start again.",
  PAYLOAD_TOO_LARGE: "The request is too large.",
  INCOMPATIBLE_HARDWARE: "The validation did not pass.",
  MODE_NOT_SUPPORTED: "This mode is not supported.",
  UNSUPPORTED_CAPABILITY: "This unit cannot do that.",
  RF_PLAN_CONFLICT: "The frequency plan conflicts.",
  PA_ROUTE_UNAVAILABLE: "There is no amplifier path for it.",
  CALIBRATION_INVALID: "The calibration is not valid.",
  INTEGRITY_ERROR: "The data did not pass its integrity check.",
  INTERLOCK_OPEN: "A safety condition does not hold.",
  RF_CHAIN_OPEN: "The RF chain is open.",
  CLOCK_NOT_READY: "The clock is not ready.",
  SYNC_NOT_READY: "The synchronisation is not ready.",
  REFERENCE_REQUIRED: "The external reference is required.",
  FAULT_LATCHED: "A latched fault has to be recovered first.",
  LOCAL_ONLY: "Only the local operator may do that now.",
  RATE_LIMITED: "Too many failed attempts; wait.",
  RESOURCE_EXHAUSTED: "The server cannot take more of these now.",
  INTERNAL_FAULT: "Internal fault.",
  BUSY: "The subsystem is not answering.",
  TIMEOUT: "It did not start in time.",
};

export const API_ERRORS = Object.fromEntries(
  API_ERROR_CODES.map((code) => [code, { ...API_ANSWERS[code], message: MESSAGES[code] }]),
) as Record<ApiErrorCode, { readonly http: number; readonly retryable: boolean; readonly message: string }>;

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
