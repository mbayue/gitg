/**
 * Response envelope shared by every successful `/api/v1` JSON endpoint.
 *
 * The request identifier in `meta.requestId` always equals the `x-request-id`
 * response header so clients can correlate responses with server logs.
 */
export interface SuccessEnvelope<T> {
  readonly data: T;
  readonly meta: {
    readonly requestId: string;
  };
}

export function success<T>(data: T, requestId: string): SuccessEnvelope<T> {
  return {
    data,
    meta: { requestId },
  };
}
