import { WorkerEntrypoint } from 'cloudflare:workers';
import type { ModelInput } from '../../worker/src/forecast/provider';
import { relayForecast } from './forecast';
import { ping } from './ping';

interface HeartbeatEnv {
  /** Optional Worker secret: the external monitor's URL, a credential. */
  INGEST_HEARTBEAT_URL?: string;
}

/**
 * Sends requests with sensitive URLs for the main Worker, which calls these methods through a
 * service binding: the ingestion heartbeat, whose URL is a credential that only this Worker holds,
 * and forecasts, whose URLs contain the requested coordinates. It is a separate Worker with tracing
 * and logs off, because Workers Traces record the full URL of every outbound fetch.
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

  ping() {
    return ping(this.env.INGEST_HEARTBEAT_URL);
  }
}
