/**
 * D1 failures that Cloudflare documents as transient: the same query can succeed when it is sent again.
 * D1 already retries a read-only query up to two more times before it reports one of these, so the
 * Worker does not retry. It tells the client to come back instead.
 * https://developers.cloudflare.com/d1/observability/debug-d1/
 */
const transientMessages = [
  'Network connection lost',
  'storage caused object to be reset',
  'reset because its code was updated',
  'Replica disconnected from primary',
  'Cannot resolve D1 DB due to transient issue',
];

export function isTransientD1Error(error: unknown) {
  if (!(error instanceof Error)) return false;
  return transientMessages.some((message) => error.message.includes(message));
}

/** Seconds a client waits before sending a request that failed with a transient D1 error again. */
export const transientRetryAfterSeconds = 30;
