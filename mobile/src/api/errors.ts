// One kind of error for everything that can go wrong with a request.

export type ApiErrorKind =
  /** No answer at all. */
  | "offline"
  /** Aurion stopped waiting. */
  | "timeout"
  /** An answer that breaks the contract. */
  | "contract"
  /** The API said no. */
  | "http";

export interface ApiErrorDetails {
  kind: ApiErrorKind;
  /** The API's own code, or "offline", "timeout", "unreadable" or "not_configured". */
  code: string;
  message?: string;
  status?: number;
  retryable?: boolean;
  retryAfterSeconds?: number | null;
  requestId?: string | null;
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | null;
  readonly requestId: string | null;
  /** When it came, in milliseconds: a wait counts from here. */
  readonly at = Date.now();

  constructor(details: ApiErrorDetails) {
    super(details.message || details.code);
    this.name = "ApiError";
    this.kind = details.kind;
    this.code = details.code;
    this.status = details.status ?? 0;
    this.retryable = details.retryable ?? true;
    this.retryAfterSeconds = details.retryAfterSeconds ?? null;
    this.requestId = details.requestId ?? null;
  }
}

/** The caller stopped a request on purpose, which is not a failure to show. */
export class RequestCancelled extends Error {
  constructor() {
    super("Cancelled");
    this.name = "RequestCancelled";
  }
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError({
    kind: "contract",
    code: "unexpected",
    message: error instanceof Error ? error.message : "",
  });
}

/** Whether a saved copy may stand in: the question was fine, only the answer did not come. */
export function mayUseSavedCopy(error: ApiError): boolean {
  return error.retryable && error.kind !== "contract";
}
