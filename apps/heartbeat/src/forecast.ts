import { fetchForecast, type ModelForecast, type ModelInput, UpstreamError } from '../../worker/src/forecast/provider';

export async function relayForecast(input: ModelInput): Promise<ModelForecast | { status: 429 | 502 | 504 }> {
  const deadline = AbortSignal.timeout(8000);
  try {
    return await fetchForecast(input, (url, init) => fetch(url, { ...init, signal: deadline }), Date.now());
  } catch (error) {
    if (deadline.aborted) return { status: 504 };
    return { status: error instanceof UpstreamError && error.status === 429 ? 429 : 502 };
  }
}
