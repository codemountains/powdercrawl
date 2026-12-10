// What the MCP server reports at runtime, repeated by its Server Card. The Web app serves the
// card, so this module must not import the MCP SDK. Tests compare these values with the server.
export const serverInfo = { name: 'Powdercrawl', version: '0.1.0' };
export const capabilities = { tools: { listChanged: true } };
// server/discover negotiates the first version and initialize the rest.
export const protocolVersions = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];
