import assert from 'node:assert/strict';
import test from 'node:test';
import { review, snapshot } from '../../scripts/pull-requests/compare-mcp-tools.mjs';

const tool = {
  name: 'weather',
  description: 'Weather',
  inputSchema: {
    required: ['station', 'date'],
    properties: { station: { enum: ['a', 'b'] }, date: { type: 'string' } },
  },
  outputSchema: { type: 'object' },
  annotations: { readOnlyHint: true },
};
const base = {
  tools: [tool, { name: 'snow' }],
  toolUpdate: { toolsRevision: '1', addedTools: ['snow'] },
  skill: 'Use snow.',
};

test('registered MCP tools round-trip without a diff', async () => {
  const current = await snapshot('.');
  assert.ok(current.tools.some(({ name }) => name === 'get_observation_history'));
  assert.ok(current.tools.some(({ name }) => name === 'get_weather_forecast'));
  assert.ok(current.toolUpdate.addedTools.includes('get_weather_forecast'));
  const avalanche = current.tools.some(({ name }) => name === 'show_avalanche_danger');
  assert.equal(current.toolUpdate.addedTools.includes('show_avalanche_danger'), avalanche);
  assert.equal(
    current.tools.some(({ name }) => name === 'refresh_avalanche_danger'),
    avalanche,
  );
  assert.ok(!current.toolUpdate.addedTools.includes('refresh_avalanche_danger'));
  assert.ok(current.toolUpdate.toolsRevision);
  assert.deepEqual(review(current, structuredClone(current)), { lines: [], warnings: [] });
});

test('tool, key and set ordering are immaterial, but tuple order matters', () => {
  const reordered = {
    ...tool,
    inputSchema: {
      properties: { date: { type: 'string' }, station: { enum: ['b', 'a'] } },
      required: ['date', 'station'],
    },
  };
  assert.deepEqual(review(base, { ...base, tools: [{ name: 'snow' }, reordered] }), { lines: [], warnings: [] });
  const tuple = (types: string[]) => ({
    ...base,
    tools: [{ ...tool, outputSchema: { prefixItems: types.map((type) => ({ type })) } }],
  });
  assert.match(review(tuple(['number', 'string']), tuple(['string', 'number'])).lines[0], /outputSchema.prefixItems/);
});

test('a breaking change reports additions, removals and changed fields with separate reminders', () => {
  const current = {
    ...base,
    tools: [
      {
        ...tool,
        description: 'Forecast',
        inputSchema: { ...tool.inputSchema, required: ['date'] },
        outputSchema: { type: 'array' },
        annotations: { readOnlyHint: false },
      },
      { name: 'rain' },
    ],
  };
  const { lines, warnings } = review(base, current);
  assert.deepEqual(lines, [
    '- snow: {"name":"snow"}',
    '- weather.annotations.readOnlyHint: true',
    '+ weather.annotations.readOnlyHint: false',
    '- weather.description: "Weather"',
    '+ weather.description: "Forecast"',
    '- weather.inputSchema.required: ["date","station"]',
    '+ weather.inputSchema.required: ["date"]',
    '- weather.outputSchema.type: "object"',
    '+ weather.outputSchema.type: "array"',
    '+ rain: {"name":"rain"}',
  ]);
  assert.equal(warnings.length, 3);
  const revised = { ...current, toolUpdate: { ...base.toolUpdate, toolsRevision: '2' } };
  assert.deepEqual(review(base, revised).warnings, [
    'Review the unchanged capability notice.',
    'Review the unchanged onboarding skill.',
  ]);
  assert.deepEqual(
    review(base, { ...revised, toolUpdate: { toolsRevision: '2', addedTools: ['rain'] }, skill: 'Use rain.' }).warnings,
    [],
  );
});
