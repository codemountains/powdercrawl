import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import { createMcpApp } from '../../apps/worker/src/mcp';
import { createWebApp } from '../../apps/worker/src/web';
import { releaseToolInputs } from '../../scripts/release/verify-mcp.mjs';
import { avalancheData, avalancheEnv } from '../support/avalanche';

const origin = 'https://powder.example';
const now = Date.parse('2026-12-25T10:00:00+09:00');
const mcp = createMcpApp();
const web = createWebApp();
const ctx = { waitUntil() {} } as unknown as ExecutionContext;
const search = 'show_avalanche_danger';
const refresh = 'refresh_avalanche_danger';
const modern = '2026-07-28';
const legacy = '2025-11-25';
const uiCapabilities = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };

async function rpc(env: Env, method: string, params: Record<string, unknown> = {}, version = modern, ui = true) {
  const name = params.name ?? params.uri;
  const meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': ui ? uiCapabilities : {},
  };
  const response = await mcp.request(
    origin + '/mcp',
    {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': version,
        ...(version === modern && { 'mcp-method': method, ...(typeof name === 'string' && { 'mcp-name': name }) }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: version === modern ? { ...params, _meta: meta } : params,
      }),
    },
    env,
    ctx,
  );
  if (
    method === 'tools/call' &&
    name === refresh &&
    env.AVALANCHE_APP_ENABLED === 'true' &&
    env.AVALANCHE_WEB_ENABLED === 'true'
  )
    assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  if (!body.error) assert.equal(response.status, 200);
  return body;
}

function call(env: Env, name: string, args: Record<string, unknown>, version = modern) {
  return rpc(env, 'tools/call', { name, arguments: args }, version);
}

test('release verification expects both avalanche tools exactly when the app is enabled', async () => {
  for (const web of ['false', 'true']) {
    for (const app of ['false', 'true']) {
      const env = {
        ...avalancheEnv(now),
        FORECAST_ENABLED: 'true',
        AVALANCHE_WEB_ENABLED: web,
        AVALANCHE_APP_ENABLED: app,
      };
      const expected = releaseToolInputs(env);
      const { tools } = (await rpc(env, 'tools/list', {}, legacy)).result;
      assert.deepEqual(tools.map((tool: { name: string }) => tool.name).sort(), Object.keys(expected).sort());
      for (const tool of tools.filter((tool: { name: string }) => [search, refresh].includes(tool.name))) {
        assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), [...expected[tool.name]].sort());
      }
    }
  }
});

test('only an enabled avalanche app advertises tools, a static view and matching resource capabilities', async (t) => {
  const env = avalancheEnv(now);
  const upstream = t.mock.method(env.HEARTBEAT, 'avalanche');
  for (const version of [modern, legacy]) {
    const { tools } = (await rpc(env, 'tools/list', {}, version)).result;
    const app = tools.find((tool: { name: string }) => tool.name === search);
    const update = tools.find((tool: { name: string }) => tool.name === refresh);
    assert.deepEqual(update._meta.ui.visibility, ['app']);
    assert.ok(app.annotations.readOnlyHint && update.annotations.readOnlyHint);
    const uri = app._meta.ui.resourceUri;
    assert.match(uri, /^ui:\/\//);
    const { resources } = (await rpc(env, 'resources/list', {}, version)).result;
    assert.deepEqual(
      resources.map((resource: { uri: string }) => resource.uri),
      [uri],
    );
    const { contents } = (await rpc(env, 'resources/read', { uri }, version)).result;
    assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.deepEqual(contents[0]._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
    assert.match(contents[0].text, /ui\/initialize/);
    assert.match(contents[0].text, /refresh_avalanche_danger/);
    assert.doesNotMatch(contents[0].text, /#f7941e|テスト山域|nadare\.jp|fetch\(/);
    const card = await (await web.request(origin + '/mcp/server-card', {}, env, ctx)).json();
    const info =
      version === modern
        ? await rpc(env, 'server/discover')
        : await rpc(
            env,
            'initialize',
            { protocolVersion: legacy, clientInfo: { name: 'test', version: '1' }, capabilities: {} },
            legacy,
          );
    assert.ok(card.capabilities.resources);
    assert.deepEqual(info.result.capabilities, card.capabilities);

    for (const key of ['AVALANCHE_APP_ENABLED', 'AVALANCHE_WEB_ENABLED']) {
      const disabled = { ...env, [key]: 'false' };
      const listed = await rpc(disabled, 'tools/list', {}, version);
      assert.doesNotMatch(JSON.stringify(listed.result), /avalanche_danger/);
      assert.ok((await rpc(disabled, 'resources/read', { uri }, version)).error);
      for (const tool of [search, refresh]) assert.ok((await call(disabled, tool, {}, version)).error);
      const off = await (await web.request(origin + '/mcp/server-card', {}, disabled, ctx)).json();
      assert.ok(!off.capabilities.resources);
    }
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('the model only sees navigation across both protocol versions', async (t) => {
  const env = avalancheEnv(now);
  t.mock.method(Date, 'now', () => now);
  for (const version of [legacy, modern]) {
    const location = { latitude: 36.777, longitude: 137.666, lang: 'en' };
    const initial = (await call(env, search, location, version)).result;
    assert.equal(initial.structuredContent.status, 'ok');
    assert.equal(initial.structuredContent.region.name, 'Test Range');
    assert.equal(initial.structuredContent.url, origin + '/en/avalanche?region=demo');
    assert.doesNotMatch(
      JSON.stringify(initial),
      /36\.777|137\.666|html|#f7941e|Considerable|expires_at|expiresAt|nadare\.jp/,
    );
    const notice = JSON.parse(initial.content[1].text);
    assert.ok(notice.addedTools.includes(search));
    assert.ok(!notice.addedTools.includes(refresh));
  }
});

test('a modern app refresh reads the current bulletin and drops expired ratings', async (t) => {
  const env = avalancheEnv(now);
  const upstream = t.mock.method(env.HEARTBEAT, 'avalanche');
  const { expires_at } = avalancheData(now).ratings[0].avalanche_information;
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const location = { latitude: 36.777, longitude: 137.666, lang: 'en' };
  const initial = (await call(env, search, location)).result;
  const args = { ...location, view_request_id: crypto.randomUUID() };
  const view = (await call(env, refresh, args)).result;
  assert.equal(view._meta.viewRequestId, args.view_request_id);
  assert.deepEqual(view.structuredContent, initial.structuredContent);
  assert.deepEqual(view.content, initial.content);
  assert.equal(view._meta.expiresAt, expires_at);
  assert.equal(view._meta.serverTime, clock);
  assert.match(view._meta.html, /Considerable/);
  assert.match(view._meta.html, /Read the full JAN bulletin/);
  clock = Date.parse(expires_at);
  const expired = (await call(env, refresh, args)).result;
  assert.equal(expired.structuredContent.status, 'no_bulletin');
  assert.equal(expired._meta.expiresAt, null);
  assert.doesNotMatch(JSON.stringify(expired), /#f7941e|Considerable|<table/);
  assert.equal(upstream.mock.calls.filter((c) => c.arguments[0] === 'ratings').length, 3);
});

test('avalanche tools support region and place selection and safely handle invalid requests and outages', async (t) => {
  const env = avalancheEnv(now);
  t.mock.method(Date, 'now', () => now);
  const list = (await call(env, search, {})).result.structuredContent;
  assert.equal(list.regions[0].code, 'demo');
  for (const args of [
    { region: 'テスト山域' },
    { query: '白馬岳' },
    { place_id: 'mountain-000465' },
    { query: '白馬八方尾根スキー場', point: 'base' },
  ]) {
    const reply = (await call(env, search, args)).result;
    assert.equal(reply.structuredContent.status, 'ok');
    assert.equal(reply.structuredContent.region.name, 'テスト山域');
    assert.doesNotMatch(JSON.stringify(reply), /警戒|#f7941e|nadare\.jp/);
  }
  const choices = (await call(env, search, { query: '赤倉温泉スキー場' })).result.structuredContent;
  assert.equal(choices.status, 'candidates');
  assert.equal(choices.candidates.length, 2);
  assert.match(choices.candidates[0].url, /place_id=ski-/);
  const invalid = (await call(env, refresh, { region: 'demo', query: '白馬岳' })).result;
  assert.ok(invalid.isError);
  assert.match(invalid.content[0].text, /\/avalanche/);
  t.mock.method(env.HEARTBEAT, 'avalanche', async () => {
    throw new Error('confidential');
  });
  const unavailable = (await call(env, refresh, { region: 'demo' })).result;
  assert.equal(unavailable.structuredContent.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(unavailable), /confidential|警戒|#f7941e|<table/);
});

test('refresh requires a modern UI declaration and a view UUID to include the card', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const env = avalancheEnv(now);
  const location = { region: 'demo' };
  const args = { ...location, view_request_id: crypto.randomUUID() };
  const params = { name: refresh, arguments: args };
  const claimedUi = { 'io.modelcontextprotocol/clientCapabilities': uiCapabilities };
  for (const reply of [
    await call(env, refresh, location, legacy),
    await call(env, refresh, args, legacy),
    await rpc(env, 'tools/call', { ...params, _meta: claimedUi }, legacy),
    await call(env, refresh, location, modern),
    await rpc(env, 'tools/call', params, modern, false),
  ]) {
    assert.equal(reply.result.structuredContent.url, origin + '/avalanche?region=demo');
    assert.doesNotMatch(reply.result.structuredContent.guidance, /アプリ/);
    assert.equal(reply.result._meta?.html, undefined);
    assert.doesNotMatch(JSON.stringify(reply), /viewRequestId|expiresAt|serverTime|警戒|#f7941e|<table|nadare\.jp/);
  }
  const invalid = await call(env, refresh, { ...location, view_request_id: 'not-a-uuid' });
  assert.ok(invalid.error || invalid.result?.isError);
  assert.equal(invalid.result?._meta?.html, undefined);
  // The SDK rejects attempts to send a modern envelope with a legacy protocol header.
  const _meta = { ...claimedUi, 'io.modelcontextprotocol/protocolVersion': modern };
  const conflicting = await rpc(env, 'tools/call', { ...params, _meta }, legacy);
  assert.ok(conflicting.error);
  assert.equal(conflicting.result, undefined);
});
