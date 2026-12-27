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
    (name === search || name === refresh) &&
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
    for (const field of ['announcedAt', 'expiresAt']) {
      assert.equal(app.outputSchema.properties[field].type, 'string');
      assert.ok(!app.outputSchema.required.includes(field));
      assert.ok(!Object.hasOwn(update.outputSchema.properties, field));
    }
    assert.ok(app.annotations.readOnlyHint && update.annotations.readOnlyHint);
    const uri = app._meta.ui.resourceUri;
    assert.match(uri, /^ui:\/\//);
    const { resources } = (await rpc(env, 'resources/list', {}, version)).result;
    const cover = tools.find((tool: { name: string }) => tool.name === 'show_snow_cover')._meta.ui.resourceUri;
    assert.deepEqual(resources.map((resource: { uri: string }) => resource.uri).sort(), [uri, cover].sort());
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
      assert.ok(off.capabilities.resources);
      const remaining = (await rpc(disabled, 'resources/list', {}, version)).result.resources;
      assert.deepEqual(
        remaining.map((resource: { uri: string }) => resource.uri),
        [cover],
      );
    }
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('only clients without an app get the current publication times and direct card link', async (t) => {
  const env = avalancheEnv(now);
  t.mock.method(Date, 'now', () => now);
  const { announced_at, expires_at } = avalancheData(now).ratings[0].avalanche_information;
  for (const lang of ['ja', 'en']) {
    const ja = lang === 'ja';
    const url = origin + (ja ? '' : '/en') + '/avalanche?region=demo';
    const params = { name: search, arguments: { latitude: 36.777, longitude: 137.666, lang } };
    for (const [version, ui] of [
      [legacy, false],
      [modern, false],
      [modern, true],
    ] as const) {
      const { result } = await rpc(env, 'tools/call', params, version, ui);
      const data = result.structuredContent;
      assert.equal(data.status, 'ok');
      assert.equal(data.region.name, ja ? 'テスト山域' : 'Test Range');
      assert.equal(data.url, ui ? url : url + '#avalanche-card');
      assert.equal(data.announcedAt, ui ? undefined : announced_at);
      assert.equal(data.expiresAt, ui ? undefined : expires_at);
      if (!ui) {
        assert.match(data.guidance, /JAN/);
        assert.match(data.guidance, /JST/);
        assert.match(data.guidance, ja ? /アルパイン.*森林限界.*森林帯/ : /Alpine.*Treeline.*Below Treeline/);
        assert.doesNotMatch(data.guidance, /アプリ|\bapp\b/i);
      }
      assert.deepEqual(JSON.parse(result.content[0].text), data);
      assert.equal(result._meta?.html, undefined);
      assert.equal(result._meta?.expiresAt, undefined);
      assert.doesNotMatch(
        JSON.stringify(result),
        /36\.777|137\.666|html|#f7941e|警戒|Considerable|avalanche_information|expires_at|nadare\.jp/,
      );
      const notice = JSON.parse(result.content[1].text);
      assert.ok(notice.addedTools.includes(search));
      assert.ok(!notice.addedTools.includes(refresh));
      assert.deepEqual(notice.addedOutputs[search].sort(), ['announcedAt', 'expiresAt']);
    }
  }
});

test('a direct link preserves the resort point and the published timestamps disappear at the cutoff', async (t) => {
  const env = avalancheEnv(now);
  const data = avalancheData(now);
  const info = data.ratings[0].avalanche_information;
  info.announced_at = '2026-12-25T07:00:00.123+09:00';
  info.expires_at = '2026-12-25T22:00+09:00';
  t.mock.method(env.HEARTBEAT, 'avalanche', async (kind: keyof typeof data) => data[kind]);
  let clock = Date.parse(info.expires_at) - 1;
  t.mock.method(Date, 'now', () => clock);
  const args = { query: '白馬八方尾根スキー場', point: 'base' };
  const current = (await call(env, search, args, legacy)).result.structuredContent;
  assert.equal(current.url, origin + '/avalanche?place_id=ski-000360&point=base#avalanche-card');
  assert.equal(current.announcedAt, info.announced_at);
  assert.equal(current.expiresAt, info.expires_at);
  clock++;
  const expired = (await call(env, search, args, legacy)).result.structuredContent;
  assert.equal(expired.status, 'no_bulletin');
  assert.match(expired.guidance, /有効な発表/);
  assert.equal(expired.announcedAt, undefined);
  assert.equal(expired.expiresAt, undefined);
});

test('clients without an app can choose a match or distinguish missing coverage from an outage', async (t) => {
  const env = avalancheEnv(now);
  t.mock.method(Date, 'now', () => now);
  const fallback = async (args: Record<string, unknown>, status: string) => {
    const { result } = await rpc(env, 'tools/call', { name: search, arguments: args }, modern, false);
    const data = result.structuredContent;
    assert.equal(data.status, status);
    assert.equal(data.announcedAt, undefined);
    assert.equal(data.expiresAt, undefined);
    assert.doesNotMatch(JSON.stringify(result), /confidential|警戒|#f7941e|nadare\.jp\/example/);
    return data;
  };
  const list = await fallback({}, 'regions');
  assert.equal(list.regions[0].code, 'demo');
  await fallback({ region: 'unknown' }, 'not_found');
  const boundary = await fallback({ latitude: 36.7, longitude: 137.5 }, 'ambiguous');
  assert.match(boundary.regions[0].url, /\?region=demo/);
  assert.match(boundary.guidance, /境界/);
  const choices = await fallback({ query: '赤倉温泉スキー場' }, 'candidates');
  assert.equal(choices.candidates.length, 2);
  for (const place of choices.candidates) assert.ok(place.url.includes('place_id=' + place.id));
  const outside = await fallback({ latitude: 0, longitude: 0, lang: 'en' }, 'outside');
  assert.match(outside.guidance, /outside/i);
  t.mock.method(env.HEARTBEAT, 'avalanche', async () => {
    throw new Error('confidential');
  });
  for (const lang of ['ja', 'en']) {
    const unavailable = await fallback({ region: 'demo', lang }, 'unavailable');
    const jan = 'https://data.nadare.jp/avalanche_informations/' + (lang === 'en' ? '?locale=en' : '');
    assert.ok(unavailable.guidance.includes(jan));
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
    assert.equal(reply.result._meta?.expiresAt, undefined);
    assert.equal(reply.result.structuredContent.announcedAt, undefined);
    assert.equal(reply.result.structuredContent.expiresAt, undefined);
    assert.deepEqual(JSON.parse(reply.result.content[0].text), reply.result.structuredContent);
    assert.doesNotMatch(JSON.stringify(reply), /viewRequestId|serverTime|警戒|#f7941e|<table|nadare\.jp/);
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
