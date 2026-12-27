import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { avalancheData } from '../support/avalanche.ts';
import { localWorker } from '../support/local-worker.mjs';

export async function verifyAvalanche(origin) {
  const now = Date.parse('2026-12-25T10:00:00+09:00');
  const data = avalancheData(now);
  const endpoints = {
    JAN_RATINGS_URL: 'https://example.nadare.jp/first/',
    JAN_AREAS_URL: 'https://example.nadare.jp/second/',
  };
  const requests = [];
  function fixture(request) {
    requests.push(request.url);
    if (request.url === endpoints.JAN_RATINGS_URL) return Response.json(data.ratings);
    if (request.url === endpoints.JAN_AREAS_URL) return Response.json(data.areas);
    return new Response(null, { status: 502 });
  }
  const { runtime } = await localWorker(fixture, undefined, {
    now,
    upstream: origin,
    avalanche: { regionCodes: 'demo', endpoints },
  });
  const client = new Client({ name: 'powdercrawl-avalanche', version: '1.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', origin), {
        fetch: (url, init) => runtime.dispatchFetch(url.toString(), init),
      }),
    );
    const { tools } = await client.listTools();
    const name = 'show_avalanche_danger';
    const toolDefinition = tools.find((tool) => tool.name === name);
    const refresh = tools.find((tool) => tool.name === 'refresh_avalanche_danger');
    assert.deepEqual(refresh._meta.ui.visibility, ['app']);
    const uri = toolDefinition._meta.ui.resourceUri;
    const { contents } = await client.readResource({ uri });
    assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.match(contents[0].text, /refresh_avalanche_danger/);
    assert.equal(requests.length, 0);
    const result = await client.callTool({ name, arguments: { query: '白馬岳' } }, { toolDefinition });
    assert.equal(result.structuredContent?.status, 'ok');
    assert.equal(result.structuredContent.region.code, 'demo');
    const { announced_at, expires_at } = data.ratings[0].avalanche_information;
    assert.equal(result.structuredContent.announcedAt, announced_at);
    assert.equal(result.structuredContent.expiresAt, expires_at);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.equal(result.structuredContent.url, origin + '/avalanche?place_id=mountain-000465#avalanche-card');
    assert.doesNotMatch(JSON.stringify(result), /警戒|#f7941e|nadare\.jp|avalanche_information/);
    assert.deepEqual(requests.sort(), Object.values(endpoints).sort());
    const page = await runtime.dispatchFetch(result.structuredContent.url);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const html = await page.text();
    assert.match(html, /id="avalanche-card"/);
    assert.match(html, /警戒/);
  } finally {
    await client.close();
    await runtime.dispose();
  }
}
