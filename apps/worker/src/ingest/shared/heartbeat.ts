import type { HeartbeatResult } from '../../../../heartbeat/src/ping';
import { errorFields } from '../../observability';

/** The RPC interface of the heartbeat Worker (`apps/heartbeat`), bound as `HEARTBEAT`. */
export interface HeartbeatService {
  ping(): Promise<HeartbeatResult>;
}

/**
 * Asks the heartbeat Worker to ping the external monitor, such as Better Stack. Only that Worker holds
 * the monitor URL, a credential, because Workers Traces record the full URL of every outbound fetch and
 * its tracing is off. A monitor outage never fails ingestion.
 */
export async function sendHeartbeat(service: HeartbeatService | undefined) {
  if (!service) return;
  let result: HeartbeatResult | { outcome: 'unavailable'; error: { name: string; message: string } };
  try {
    result = await service.ping();
  } catch (error) {
    // The binding call failed. The monitor URL never reaches this Worker, so the message cannot contain it.
    result = { outcome: 'unavailable', error: errorFields(error) };
  }
  if (result.outcome === 'sent' || result.outcome === 'unconfigured') return;
  console.warn(JSON.stringify({ operation: 'heartbeat', ...result }));
}
