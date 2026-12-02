import type { ErrorCode } from '@agent-bridge/protocol';

/** An error that maps onto a wire `response` error code. Anything else is reported as `internal`. */
export class ServerError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ServerError';
  }
}
