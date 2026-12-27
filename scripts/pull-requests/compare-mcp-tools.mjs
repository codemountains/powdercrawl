import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

async function readSkill(root) {
  try {
    return await readFile(resolve(root, 'plugins/chatgpt/skills/powdercrawl/SKILL.md'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Pull request base commits from before the Claude plugin got its own skill keep the skill here.
    return readFile(resolve(root, 'plugins/powdercrawl/skills/powdercrawl/SKILL.md'), 'utf8');
  }
}

export async function snapshot(root) {
  const { serverFor } = await import(resolve(root, 'apps/worker/src/mcp/server.ts'));
  const skill = await readSkill(root);
  const client = new Client({ name: 'tool-review', version: '1' });
  const config = JSON.parse(await readFile(resolve(root, 'wrangler.jsonc'), 'utf8'));
  // Deployments turn the avalanche tools on through GitHub variables. Always review them.
  const vars = { ...config.vars, AVALANCHE_WEB_ENABLED: 'true', AVALANCHE_APP_ENABLED: 'true' };
  const server = serverFor(vars, {}, 'https://powder.example');
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const tools = [];
  let toolUpdate;
  try {
    await server.connect(remote);
    await client.connect(local);
    let cursor;
    do {
      const page = await client.listTools({ cursor });
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    // This directory uses static data, so we can read the notice clients actually get
    // for this configuration without a database or any upstream requests.
    const reply = await client.callTool({ name: 'list_regions', arguments: {} });
    if (reply.isError || reply.content[1]?.type !== 'text') throw new Error('Missing MCP capability notice.');
    toolUpdate = JSON.parse(reply.content[1].text);
  } finally {
    await client.close();
    await server.close();
  }
  // Compare the wire representation, dropping optional SDK fields with undefined values.
  return JSON.parse(JSON.stringify({ tools, toolUpdate, skill }));
}

const unordered = new Set(['required', 'enum', 'type', 'allOf', 'anyOf', 'oneOf']);

function normalize(value, key) {
  if (Array.isArray(value)) {
    const items = value.map((item) => normalize(item));
    if (unordered.has(key)) items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return items;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, normalize(value[k], k)]),
    );
  }
  return value;
}

function definitions(tools) {
  return normalize(Object.fromEntries(tools.map((tool) => [tool.name, tool])));
}

function diff(before, after, path, lines) {
  if (isDeepStrictEqual(before, after)) return;
  if (
    before &&
    after &&
    typeof before === 'object' &&
    typeof after === 'object' &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      diff(
        Object.hasOwn(before, key) ? before[key] : undefined,
        Object.hasOwn(after, key) ? after[key] : undefined,
        path ? path + '.' + key : key,
        lines,
      );
    }
    return;
  }
  if (before !== undefined) lines.push('- ' + path + ': ' + JSON.stringify(before));
  if (after !== undefined) lines.push('+ ' + path + ': ' + JSON.stringify(after));
}

export function review(base, current) {
  const lines = [];
  const warnings = [];
  diff(definitions(base.tools), definitions(current.tools), '', lines);
  if (lines.length) {
    const { toolsRevision: oldRevision, ...oldNotice } = base.toolUpdate;
    const { toolsRevision, ...notice } = current.toolUpdate;
    if (!toolsRevision || toolsRevision === oldRevision) warnings.push('Update toolsRevision.');
    if (isDeepStrictEqual(normalize(oldNotice), normalize(notice)))
      warnings.push('Review the unchanged capability notice.');
    if (base.skill === current.skill) warnings.push('Review the unchanged onboarding skill.');
  }
  return { lines, warnings };
}

if (import.meta.main) {
  const { lines, warnings } = review(await snapshot(process.argv[2]), await snapshot('.'));
  const summary = ['## MCP tools/list', ''];
  if (lines.length) {
    summary.push(
      'Review the revision, capability notice and onboarding skill. Intentional breaking changes are allowed.',
      '',
    );
    for (const warning of warnings) {
      console.log('::warning::MCP tools changed. ' + warning);
      summary.push('- ' + warning);
    }
    // Keep generated text inside the code block, even for Markdown in tool descriptions.
    summary.push('', '```diff', ...lines, '```');
  } else {
    summary.push('No tool definition changes.');
  }
  const report = summary.join('\n') + '\n';
  process.stdout.write(report);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
}
