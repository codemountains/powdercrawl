import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chromium } from 'playwright-core';
import type { Env } from '../../apps/worker/src/env';
import { createMcpApp } from '../../apps/worker/src/mcp';
import { createWebApp } from '../../apps/worker/src/web';

export const origin = 'https://powder.example';

export async function openMapViews(
  name: 'show_snow_cover' | 'show_weather_map',
  t: TestContext,
  env: Env,
  selection: Record<string, unknown>,
  width = 350,
) {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const web = createWebApp();
  const mcp = createMcpApp();
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      fetch: (url, init) => mcp.request(String(url), init, env, ctx),
    }),
  );
  const tool = (await client.listTools()).tools.find((item) => item.name === name);
  const resource = await client.readResource({ uri: tool._meta.ui.resourceUri });
  const call = (params: Record<string, unknown>) =>
    client.callTool({ name: tool.name, arguments: params }, { toolDefinition: tool });
  const output = await call(selection);
  assert.ok(!output.isError, JSON.stringify(output.content));
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/frame')
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: resource.contents[0].text });
    if (url.pathname === '/host')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<script>
      addEventListener('message', ({source, data}) => {
        const send = message => source.postMessage({jsonrpc: '2.0', ...message}, '*');
        if (data.method === 'ui/initialize') send({id:data.id,result:{protocolVersion:'2026-01-26',hostCapabilities:{openLinks:{}}}});
        if (data.method === 'ui/notifications/initialized') send({method:'ui/notifications/tool-result',params:${JSON.stringify(output)}});
        if (data.method === 'ui/open-link') {
          document.querySelector('output').textContent = data.params.url;
          send({id: data.id, result: {}});
        }
      });
      </script><iframe sandbox="allow-scripts" style="width:${width}px;height:800px;border:0" src="/frame"></iframe><output></output>`,
      });
    if (
      /^\/(?:viirs\/(?:maplibre\/)?|weather-map\/|fonts\/|clients\/)?[\w.-]+\.(?:css|m?js|woff2|json|svg|png|ico)$/.test(
        url.pathname,
      )
    ) {
      return route.fulfill({
        path: 'apps/worker/public' + url.pathname,
        headers: { 'access-control-allow-origin': '*' },
      });
    }
    const response = await web.request(url.href, {}, env, ctx);
    // Playwright supplies an intercepted response directly, after the browser's HTTP decoder.
    const headers = Object.fromEntries(response.headers);
    let body = Buffer.from(await response.arrayBuffer());
    if (headers['content-encoding'] === 'gzip') {
      delete headers['content-encoding'];
      body = gunzipSync(body);
    }
    return route.fulfill({
      status: response.status,
      headers,
      body,
    });
  });
  return { page, output, errors, call, web };
}
