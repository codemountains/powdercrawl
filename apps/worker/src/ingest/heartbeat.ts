/**
 * Pings an external heartbeat monitor, such as Better Stack, when one is configured.
 * A missed ping is the alert, so failures send nothing: retries within the hour are normal.
 * Data freshness is checked separately by the Grafana stale-observation alert.
 * The URL is a credential, so it is never logged, and a monitor outage never fails ingestion.
 */
export async function sendHeartbeat(url: string | undefined) {
  if (!url) return;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    await response.body?.cancel();
    if (!response.ok) console.warn(JSON.stringify({ heartbeat: "rejected", status: response.status }));
  } catch (error) {
    console.warn(JSON.stringify({ heartbeat: "unreachable", error: error instanceof Error ? error.name : "unknown" }));
  }
}
