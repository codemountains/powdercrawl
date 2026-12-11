/**
 * Pings an external heartbeat monitor, such as Better Stack, when one is configured.
 * The URL is a credential, so it is never logged, and a monitor outage never fails ingestion.
 */
export async function sendHeartbeat(url: string | undefined) {
  if (!url) return;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    await response.body?.cancel();
    if (!response.ok) {
      console.warn(JSON.stringify({ operation: 'heartbeat', outcome: 'rejected', status: response.status }));
    }
  } catch (error) {
    // The message of a network error can contain the URL, so only the error's name is logged.
    const name = error instanceof Error ? error.name : 'unknown';
    console.warn(JSON.stringify({ operation: 'heartbeat', outcome: 'unreachable', error: { name } }));
  }
}
