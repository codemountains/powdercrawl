/** What the heartbeat Worker reports to its caller. It never carries the monitor URL, which is a credential. */
export type HeartbeatResult =
  | { outcome: 'sent' | 'unconfigured' }
  | { outcome: 'rejected'; status: number }
  | { outcome: 'unreachable'; error: { name: string } };

/** Pings the external heartbeat monitor, such as Better Stack. A monitor outage is reported, never thrown. */
export async function ping(url: string | undefined): Promise<HeartbeatResult> {
  if (!url) return { outcome: 'unconfigured' };
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    await response.body?.cancel();
    return response.ok ? { outcome: 'sent' } : { outcome: 'rejected', status: response.status };
  } catch (error) {
    // The message of a network error can contain the URL, so only the error's name is reported.
    return { outcome: 'unreachable', error: { name: error instanceof Error ? error.name : 'unknown' } };
  }
}
