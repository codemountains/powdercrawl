const origin = 'https://powdercrawl.com';

async function checkResponse(response, label, expectedType) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status === 200 && type === expectedType) return;
  await response.body?.cancel();
  throw new Error(
    `${label} returned HTTP ${response.status} (${type || 'no Content-Type'}). Expected HTTP 200 with ${expectedType}.`,
  );
}

export async function verifyProduction(send = fetch) {
  const options = { redirect: 'error', signal: AbortSignal.timeout(15_000) };
  const headers = { 'User-Agent': 'powdercrawl-release-probe/1.0' };
  const page = await send(origin + '/', { ...options, headers });
  await checkResponse(page, 'The public homepage', 'text/html');
  await page.body?.cancel();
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
  await checkResponse(response, 'The public MCP ping', 'application/json');
  const rpc = await response.json().catch(() => null);
  if (
    rpc?.jsonrpc !== '2.0' ||
    rpc.id !== 1 ||
    rpc.error ||
    rpc.result === null ||
    typeof rpc.result !== 'object' ||
    Array.isArray(rpc.result)
  ) {
    throw new Error(`The public MCP ping returned HTTP ${response.status} without a successful JSON-RPC result.`);
  }
}

if (import.meta.main) {
  await verifyProduction();
  console.log('The production homepage and MCP ping passed.');
}
