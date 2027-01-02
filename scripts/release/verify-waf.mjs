import { setTimeout as delay } from 'node:timers/promises';
import { isAccessLoginRedirect } from './access-denial.mjs';

const hostnamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.powdercrawl\.com$/;
const burstSize = 12;
const maxBursts = 8;

export async function verifyWaf(env, fetchImpl = fetch, sleep = delay, log = console.log) {
  const { WAF_VERIFY_HOSTNAME: hostname, CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
  if (!hostname || hostname.trim() !== hostname || !hostnamePattern.test(hostname)) {
    throw new Error('WAF_VERIFY_HOSTNAME must be a single-level subdomain of powdercrawl.com.');
  }
  if (!id || !secret) throw new Error('Set both Cloudflare Access service token credentials.');
  const origin = new URL(`https://${hostname}`);

  async function request(path, init, authenticated = true) {
    try {
      const headers = new Headers(init.headers);
      if (authenticated) {
        headers.set('CF-Access-Client-Id', id);
        headers.set('CF-Access-Client-Secret', secret);
      }
      return await fetchImpl(new URL(path, origin), {
        ...init,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new Error(`Request to the WAF verification host failed (${path}).`);
    }
  }

  const homepage = { headers: { Accept: 'text/html' } };
  const ping = {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  };

  for (const [path, init] of [
    ['/', homepage],
    ['/mcp', ping],
  ]) {
    const response = await request(path, init, false);
    await response.body?.cancel();
    // The dedicated WAF verification host also supports direct Service Auth denials.
    if (![401, 403].includes(response.status) && !isAccessLoginRedirect(response))
      throw new Error(`Unauthenticated ${path} must be denied by Access.`);
  }

  const page = await request('/', homepage);
  await page.body?.cancel();
  if (!page.ok || !/\bnoindex\b/i.test(page.headers.get('x-robots-tag') ?? '')) {
    throw new Error('The authenticated homepage must respond successfully with noindex.');
  }

  const mcp = await request('/mcp', ping);
  const message = await mcp.json().catch(() => null);
  if (!mcp.ok || message?.jsonrpc !== '2.0' || message?.id !== 1 || !message?.result || message.error) {
    throw new Error('The authenticated MCP ping must return a successful JSON-RPC response.');
  }
  log('Access denied anonymous requests and accepted the authenticated Web and MCP probes.');

  const bot = { headers: { Accept: 'text/html', 'User-Agent': 'powdercrawl-waf-verification-bot/1.0' } };
  const botHome = await request('/', bot);
  await botHome.body?.cancel();
  if (!botHome.ok || botHome.headers.has('cf-mitigated')) {
    throw new Error('A self-declared bot must reach the homepage without a challenge.');
  }
  const botData = await request('/stations', bot);
  await botData.body?.cancel();
  if (botData.status !== 403 || botData.headers.get('cf-mitigated') !== 'challenge') {
    throw new Error(
      `Expected a Cloudflare challenge for a self-declared bot on a data page, received HTTP ${botData.status}.`,
    );
  }
  log('Cloudflare challenged the unverified bot on a data page and left the homepage open.');

  // The verification Worker returns 406 for unsupported JSON without fetching any forecast.
  // The assistant's help URL also matches the general crawler challenge.
  for (const path of ['/forecast', '/forecast/map']) {
    for (const [agent, expected] of [
      [bot.headers['User-Agent'], 403],
      ['ExaUser/1.0 (+https://exauser.crawler.exa.ai)', 406],
    ]) {
      const response = await request(path, { headers: { Accept: 'application/json', 'User-Agent': agent } });
      await response.body?.cancel();
      if (response.status !== expected || response.headers.has('cf-mitigated')) {
        throw new Error(
          `Expected HTTP ${expected} without a challenge on ${path} for ${agent}, received HTTP ${response.status}.`,
        );
      }
    }
  }
  log('The forecast rule blocked the crawler and allowed the user-directed fetch to reach the Worker.');

  const browser = {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0',
    },
  };
  for (const [path, challenged] of [
    ['/forecast?place_id=ski-000360', true],
    ['/forecast?q=hakuba', false],
  ]) {
    const response = await request(path, browser);
    await response.body?.cancel();
    const mitigated = response.headers.get('cf-mitigated') === 'challenge';
    if (mitigated !== challenged || response.status !== (challenged ? 403 : 406)) {
      throw new Error(
        `Expected ${challenged ? 'a challenge' : 'HTTP 406 without a challenge'} for a browser on ${path}, received HTTP ${response.status}.`,
      );
    }
  }
  log('Cloudflare challenged the browser on a point forecast and left location search open.');

  async function sampleRateLimit() {
    const response = await request('/observations/search', { headers: { Accept: 'application/json' } });
    if (response.status === 429) {
      const error = await response.json().catch(() => null);
      if (error?.error_code !== 1015 || error.cloudflare_error !== true) {
        throw new Error("Received HTTP 429 without Cloudflare's WAF rate-limit error (1015).");
      }
      return { retryAfter: Number(response.headers.get('retry-after')) || 0 };
    }
    await response.body?.cancel();
    if (response.status !== 406) {
      throw new Error(`Expected HTTP 406 from the protected path, received HTTP ${response.status}.`);
    }
    return null;
  }

  if (await sampleRateLimit()) throw new Error('The protected path was already rate-limited before the burst.');

  for (let burst = 0; burst < maxBursts; burst += 1) {
    // Cloudflare can take a few seconds to propagate the counter after the initial burst.
    if (burst >= maxBursts - 2) await sleep(1_000);
    const results = await Promise.all(Array.from({ length: burstSize }, sampleRateLimit));
    const blocks = results.filter(Boolean);
    if (!blocks.length) continue;

    log('Cloudflare WAF returned HTTP 429 with error 1015 on the protected path.');
    const retryAfter = Math.max(12, ...blocks.map((block) => block.retryAfter));
    if (retryAfter > 60) throw new Error('The WAF retry interval is too long for the recovery probe.');
    await sleep((retryAfter + 1) * 1_000);
    if (await sampleRateLimit()) throw new Error('The protected path remained WAF-rate-limited after the cooldown.');
    log('The protected path recovered after the WAF cooldown.');
    return;
  }

  throw new Error('The WAF limit did not activate within the bounded burst.');
}

if (import.meta.main) {
  try {
    await verifyWaf(process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
