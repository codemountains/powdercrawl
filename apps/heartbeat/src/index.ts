import { WorkerEntrypoint } from 'cloudflare:workers';
import type { ForecastInput } from '../../worker/src/forecast/provider';
import { relayForecast } from './forecast';
import { ping } from './ping';

interface HeartbeatEnv {
  /** Optional Worker secret: the external monitor's URL, a credential. */
  INGEST_HEARTBEAT_URL?: string;
}

/**
 * Sends the ingestion heartbeat for the main Worker, which calls `ping` through a service binding.
 * It is a separate Worker with tracing and logs off, because Workers Traces record the full URL of
 * every outbound fetch, and only this Worker holds the monitor URL.
 */
export default class Heartbeat extends WorkerEntrypoint<HeartbeatEnv> {
  /**
   * Cloudflare rejects a Worker without an event handler, and RPC methods do not count. The Worker
   * has no public URL, so only a service binding's `fetch` could reach this.
   */
  fetch() {
    return new Response(null, { status: 404 });
  }

  // Keep the outbound URL with the requested coordinates out of the main Worker's traces.
  forecast(input: ForecastInput) {
    return relayForecast(input);
  }

  ping() {
    return ping(this.env.INGEST_HEARTBEAT_URL);
  }
}
