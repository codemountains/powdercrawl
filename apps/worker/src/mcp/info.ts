export const serverInfo = { name: 'Powdercrawl', version: '0.1.0' };
export function capabilities(avalancheApp: boolean) {
  return { tools: { listChanged: true }, ...(avalancheApp && { resources: { listChanged: true } }) };
}
// server/discover negotiates the first version and initialize the rest.
export const protocolVersions = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];
