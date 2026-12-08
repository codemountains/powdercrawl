// Every JMA request gives up well before the Worker's own time limit.
const timeout = 25_000;
const maxFileSize = 2 * 1024 * 1024;

export function fetchJma(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, signal: AbortSignal.timeout(timeout) });
}

/** JMA answers 404 or 410 for a file it has not published or has already removed. */
export function isUnpublished(response: Response): boolean {
  return response.status === 404 || response.status === 410;
}

/** Reads a whole body, cancelling the download as soon as it exceeds maxBytes. */
export async function readBounded(body: ReadableStream<Uint8Array>, maxBytes: number, oversized: string) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(oversized);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readJmaBody(response: Response): Promise<ArrayBuffer> {
  if (!response.body) throw new Error('missing JMA response body');
  return (await readBounded(response.body, maxFileSize, 'JMA response exceeds size limit')).buffer;
}
