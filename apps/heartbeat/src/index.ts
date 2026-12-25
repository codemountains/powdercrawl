import { WorkerEntrypoint } from 'cloudflare:workers';
import type { ModelInput } from '../../worker/src/forecast/provider';
import { type AvalancheEnv, relayAvalanche } from './avalanche';
import { relayForecast } from './forecast';
import { ping } from './ping';

interface HeartbeatEnv extends AvalancheEnv {
  /** Optional Worker secret: the external monitor's URL, a credential. */
  INGEST_HEARTBEAT_URL?: string;
}

/**
 * The main Worker uses a service binding for the ingestion heartbeat, JAN data and forecasts.
 * This Worker keeps tracing and logs off because Workers Traces would record the monitor
 * credential, JAN endpoints and forecast coordinates in the outbound URLs.
 */
export default class Heartbeat extends WorkerEntrypoint<HeartbeatEnv> {
  /**
   * Cloudflare rejects a Worker without an event handler, and RPC methods do not count. The Worker
   * has no public URL, so only a service binding's `fetch` could reach this.
   */
  fetch() {
    return new Response(null, { status: 404 });
  }

  forecast(input: ModelInput) {
    return relayForecast(input);
  }

  avalanche(source: 'ratings' | 'areas', approvedCodes?: string[]) {
    return relayAvalanche(this.env, source, approvedCodes);
  }

  ping() {
    return ping(this.env.INGEST_HEARTBEAT_URL);
  }
}
