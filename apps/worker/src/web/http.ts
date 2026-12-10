import { sha256Hex } from '@powdercrawl/snow-data/digest';
// A more specific media range overrides a wildcard, including a q=0 veto.
export function preferredFormat(accept: string | null): 'html' | 'markdown' | null {
  if (!accept?.trim()) return 'html';
  const ranges = accept
    .toLowerCase()
    .split(',')
    .map((range, index) => {
      const [type, ...params] = range.trim().split(';');
      const weight = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const q = weight === undefined ? 1 : Number(weight.slice(2));
      return { type: type.trim(), q: q >= 0 && q <= 1 ? q : 0, index };
    });
  function preference(mime: string) {
    for (const type of [mime, 'text/*', '*/*']) {
      const matches = ranges.filter((range) => range.type === type);
      if (matches.length) return matches.reduce((a, b) => (a.q >= b.q ? a : b));
    }
    return { q: 0, index: Infinity };
  }
  const html = preference('text/html');
  const md = preference('text/markdown');
  if (html.q === 0 && md.q === 0) return null;
  return md.q > html.q || (md.q === html.q && md.index < html.index) ? 'markdown' : 'html';
}

export async function representation(body: string, headers: Headers, request: Request, status = 200) {
  // Send the bytes the ETag hashes, so the body is encoded once.
  const bytes = new TextEncoder().encode(body);
  headers.set('ETag', '"' + (await sha256Hex(bytes)) + '"');
  return conditional(new Response(bytes, { status, headers }), request);
}

export function conditional(response: Response, request: Request) {
  const candidates = request.headers
    .get('If-None-Match')
    ?.split(',')
    .map((s) => s.trim().replace(/^W\//, ''));
  if (response.status === 200 && candidates?.some((tag) => tag === '*' || tag === response.headers.get('ETag'))) {
    return new Response(null, { status: 304, headers: response.headers });
  }
  return response;
}
