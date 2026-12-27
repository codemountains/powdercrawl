import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Env } from '../../apps/worker/src/env';
import { createMcpApp } from '../../apps/worker/src/mcp';
import { snowCoverMap } from '../../apps/worker/src/viirs/map';

const origin = 'https://powder.example';
const mimeType = 'text/html;profile=mcp-app';
const name = 'show_snow_cover';
const date = '2026-12-26';
const location = { latitude: 36.7, longitude: 137.83 };
const granule = 'VJ110A1F.A2026360.h29v05.002.2026361073115.h5';

for (const ui of [true, false]) {
  test(`satellite snow cover returns the same observations ${ui ? 'with MCP Apps' : 'to legacy clients'}`, async (t) => {
    const day = { date, retrievedAt: '2026-12-27T09:00:00Z', tiles: { h29v05: granule } };
    let pixel = [87, 2];
    const get = t.mock.fn(async (key: string, options?: R2GetOptions) => {
      if (key === 'viirs/v1/index.json') return Response.json({ days: [day] });
      assert.equal(key, 'viirs/v1/2026-12-26/h29v05.bin');
      assert.deepEqual(options?.range, { offset: 5934304, length: 2 });
      return new Response(Uint8Array.from(pixel));
    });
    const env = { RAW: { get }, MCP_USAGE: { writeDataPoint() {} } } as unknown as Env;
    const mcp = createMcpApp();
    const ctx = { waitUntil() {} } as unknown as ExecutionContext;
    const client = new Client(
      { name: 'snow-cover-test', version: '1' },
      {
        versionNegotiation: { mode: ui ? { pin: '2026-07-28' } : 'legacy' },
        capabilities: ui ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } } : {},
      },
    );
    t.after(() => client.close());
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      fetch: (url, init) => mcp.request(String(url), init, env, ctx),
    });
    await client.connect(transport);
    const tool = (await client.listTools()).tools.find((item) => item.name === name);
    assert.ok(tool?.annotations?.readOnlyHint);
    assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}).sort(), ['date', 'lang', 'latitude', 'longitude']);
    if (ui) {
      const uri = tool._meta.ui.resourceUri;
      assert.match(uri, /^ui:\/\//);
      const { contents } = await client.readResource({ uri });
      const resource = contents[0];
      assert.equal(resource.mimeType, mimeType);
      assert.deepEqual(resource._meta.ui, {
        domain: origin,
        csp: { connectDomains: [origin], resourceDomains: [origin] },
      });
      assert.ok(resource.text.includes(snowCoverMap(origin, 'ja', true)));
      assert.ok(resource.text.includes(origin + '/snow-cover'));
      assert.ok(!resource.text.includes(date));
    }
    assert.equal(get.mock.callCount(), 0);
    const call = (args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }, { toolDefinition: tool });
    const national = await call({});
    assert.equal(national.structuredContent?.lang, 'ja');
    assert.equal(national.structuredContent?.date, date);
    assert.ok(!Object.hasOwn(national.structuredContent, 'point'));
    assert.equal(get.mock.callCount(), 1);
    const result = await call({ ...location, date, lang: 'en' });
    assert.ok(!result.isError);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    const data = result.structuredContent;
    assert.match(data.source, /VJ110A1F/);
    assert.equal(data.doi, 'https://doi.org/10.5067/2YJ7GZPW2NNB');
    assert.equal(new URL(data.url).pathname, '/en/snow-cover');
    assert.deepEqual(data.point, {
      ...location,
      snow: true,
      ndsi: 87,
      code: 87,
      cloudPersistenceDays: 2,
      observedDate: '2026-12-24',
      granule,
    });
    pixel = [255, 255];
    const missing = await call(location);
    assert.equal(missing.structuredContent?.point.snow, null);
    assert.equal(missing.structuredContent?.point.observedDate, null);
    for (const args of [
      { latitude: 36 },
      { ...location, longitude: 180 },
      { date: '2026-02-30' },
      { date: '2026-12-01' },
    ]) {
      const invalid = await call(args);
      assert.equal(invalid.isError, true);
      assert.equal(invalid.structuredContent, undefined);
    }
  });
}
