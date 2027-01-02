/**
 * D1 failures that can pass when the same query is sent again. Cloudflare documents most of them as
 * transient, and D1 already retries a read-only query up to two more times before it reports one.
 * "D1 DB is overloaded" means requests queued for too long. Production has seen it within milliseconds
 * at a low query rate, while other reads succeeded, so it is worth another attempt as well.
 * https://developers.cloudflare.com/d1/observability/debug-d1/
 */
const transientMessages = [
  'Network connection lost',
  'storage caused object to be reset',
  'reset because its code was updated',
  'Replica disconnected from primary',
  'Cannot resolve D1 DB due to transient issue',
  'D1 DB is overloaded',
];

export function isTransientD1Error(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  return transientMessages.some((message) => error.message.includes(message));
}
