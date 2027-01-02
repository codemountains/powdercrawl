import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyWaf } from '../../scripts/release/verify-waf.mjs';

const env = {
  WAF_VERIFY_HOSTNAME: 'example-waf-probe.powdercrawl.com',
  CF_ACCESS_CLIENT_ID: 'test-access-id',
  CF_ACCESS_CLIENT_SECRET: 'test-access-secret',
};

const challenge = () => new Response('Just a moment...', { status: 403, headers: { 'cf-mitigated': 'challenge' } });

function verification(
  rateResponse: (samples: number, recovered: boolean) => Response,
  botDataResponse: () => Response = challenge,
  forecastResponse = (assistant: boolean) => new Response(null, { status: assistant ? 406 : 403 }),
  browserResponse = (search: boolean) => (search ? new Response(null, { status: 406 }) : challenge()),
) {
  let samples = 0;
  let recovered = false;
  const sleepTimes: number[] = [];
  const log = () => {};

  const fetch = async (url: URL, init: RequestInit) => {
    assert.equal(url.hostname, env.WAF_VERIFY_HOSTNAME);
    assert.equal(init.redirect, 'manual');
    const headers = new Headers(init.headers);
    const id = headers.get('CF-Access-Client-Id');
    const secret = headers.get('CF-Access-Client-Secret');
    if (!id) {
      assert.equal(secret, null);
      return url.pathname === '/'
        ? new Response(null, { status: 403 })
        : Response.redirect('https://test-team.cloudflareaccess.com/cdn-cgi/access/login/example', 302);
    }
    assert.equal(id, env.CF_ACCESS_CLIENT_ID);
    assert.equal(secret, env.CF_ACCESS_CLIENT_SECRET);
    if (url.pathname === '/') return new Response('Powdercrawl', { headers: { 'X-Robots-Tag': 'noindex, follow' } });
    if (url.pathname === '/stations') {
      assert.match(headers.get('User-Agent') ?? '', /bot/);
      return botDataResponse();
    }
    if (url.pathname === '/forecast' || url.pathname === '/forecast/map') {
      assert.equal(headers.get('Accept'), 'application/json');
      if (headers.get('User-Agent')?.startsWith('Mozilla/')) return browserResponse(url.searchParams.has('q'));
      return forecastResponse(headers.get('User-Agent')?.startsWith('ExaUser/') === true);
    }
    if (url.pathname === '/mcp') {
      assert.equal(init.method, 'POST');
      assert.equal(JSON.parse(init.body as string).method, 'ping');
      return Response.json({ jsonrpc: '2.0', id: 1, result: {} });
    }
    assert.equal(url.pathname, '/observations/search');
    assert.equal(headers.get('Accept'), 'application/json');
    samples += 1;
    return rateResponse(samples, recovered);
  };

  return {
    run: () =>
      verifyWaf(
        env,
        fetch,
        async (ms: number) => {
          sleepTimes.push(ms);
          if (ms > 1_000) recovered = true;
        },
        log,
      ),
    samples: () => samples,
    sleepTimes,
  };
}

test('WAF probe checks Access, requires the Cloudflare block and confirms recovery', async () => {
  const probe = verification((samples, recovered) =>
    samples > 60 && !recovered
      ? Response.json({ error_code: 1015, cloudflare_error: true }, { status: 429, headers: { 'Retry-After': '14' } })
      : new Response(null, { status: 406 }),
  );
  await probe.run();
  assert.ok(probe.samples() > 61 && probe.samples() < 98);
  assert.deepEqual(probe.sleepTimes, [15_000]);
});

test('WAF probe requires the zone challenge for an unverified bot on a data page', async () => {
  const probe = verification(
    () => new Response(null, { status: 406 }),
    () => new Response('Not found', { status: 404 }),
  );
  await assert.rejects(probe.run(), /challenge for a self-declared bot on a data page, received HTTP 404/);
  assert.equal(probe.samples(), 0);
});

test('WAF probe distinguishes forecast blocks from challenges and requires user-directed access', async () => {
  for (const assistant of [false, true]) {
    const probe = verification(
      () => assert.fail('Forecast checks must precede rate limiting'),
      challenge,
      (user) => (user === assistant ? challenge() : new Response(null, { status: 403 })),
    );
    await assert.rejects(
      probe.run(),
      new RegExp(`Expected HTTP ${assistant ? 406 : 403} without a challenge on /forecast`),
    );
  }
});

test('WAF probe requires a browser challenge on point forecasts but not on location search', async () => {
  for (const search of [false, true]) {
    const probe = verification(
      () => assert.fail('Forecast checks must precede rate limiting'),
      challenge,
      undefined,
      () => (search ? challenge() : new Response(null, { status: 406 })),
    );
    await assert.rejects(
      probe.run(),
      search
        ? /without a challenge for a browser on \/forecast\?q=/
        : /a challenge for a browser on \/forecast\?place_id=/,
    );
  }
});

test('WAF probe rejects a Worker rate limit without passing it off as a WAF block', async () => {
  const probe = verification((samples) =>
    samples > 60
      ? new Response('Too many requests', { status: 429, headers: { 'Retry-After': '60' } })
      : new Response(null, { status: 406 }),
  );
  await assert.rejects(probe.run(), /429 without Cloudflare/);
  assert.deepEqual(probe.sleepTimes, []);
});

test('WAF probe bounds the number of requests when the block does not activate', async () => {
  const probe = verification(() => new Response(null, { status: 406 }));
  await assert.rejects(probe.run(), /did not activate/);
  assert.equal(probe.samples(), 97);
  assert.deepEqual(probe.sleepTimes, [1_000, 1_000]);
});

test('WAF probe refuses public application responses before sending any token', async () => {
  await assert.rejects(
    verifyWaf(env, async (_url: URL, init: RequestInit) => {
      assert.equal(new Headers(init.headers).has('CF-Access-Client-Secret'), false);
      return new Response('Powdercrawl');
    }),
    /Unauthenticated/,
  );
});

test('WAF probe refuses production, workers.dev staging, and hosts outside the verification zone', async () => {
  for (const hostname of [
    'powdercrawl.com',
    'powdercrawl-staging.example.workers.dev',
    'https://example-waf-probe.powdercrawl.com',
    'example.org',
    'a.b.powdercrawl.com',
  ]) {
    await assert.rejects(
      verifyWaf({ ...env, WAF_VERIFY_HOSTNAME: hostname }, async () => {
        assert.fail('The probe must reject the hostname before sending a request');
      }),
      /WAF_VERIFY_HOSTNAME/,
    );
  }
});
