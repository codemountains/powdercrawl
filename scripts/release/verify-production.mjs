const origin = 'https://powdercrawl.com';

export async function verifyProduction(send = fetch) {
  const options = { redirect: 'error', signal: AbortSignal.timeout(15_000) };
  const headers = { 'User-Agent': 'powdercrawl-release-probe/1.0' };
  const page = await send(origin + '/', { ...options, headers });
  await page.body?.cancel();
  if (page.status !== 200 || page.headers.get('content-type')?.split(';')[0] !== 'text/html') {
    throw new Error('The public homepage must return HTTP 200 with HTML.');
  }
  const response = await send(origin + '/mcp', {
    ...options,
    method: 'POST',
    headers: {
      ...headers,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  const rpc = await response.json();
  if (
    response.status !== 200 ||
    rpc?.jsonrpc !== '2.0' ||
    rpc.id !== 1 ||
    rpc.error ||
    rpc.result === null ||
    typeof rpc.result !== 'object' ||
    Array.isArray(rpc.result)
  ) {
    throw new Error('The public MCP endpoint must return a successful ping.');
  }
}

if (import.meta.main) {
  await verifyProduction();
  console.log('The production homepage and MCP ping passed.');
}
