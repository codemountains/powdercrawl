import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cloudCoverVariables } from '../../apps/worker/src/forecast/provider';

const root = fileURLToPath(new URL('../../plugins/powdercrawl/', import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const chatgptJson = (path: string) =>
  JSON.parse(readFileSync(new URL('../../plugins/chatgpt/' + path, import.meta.url), 'utf8'));

test('the Claude manifest matches the ChatGPT listing', () => {
  const claude = json('.claude-plugin/plugin.json');
  const chatgpt = chatgptJson('plugin.json');
  const listing = chatgpt.extensions['com.openai'].interface;
  for (const field of ['name', 'version', 'author', 'repository']) {
    assert.ok(chatgpt[field], field);
    assert.deepEqual(claude[field], chatgpt[field], field);
  }
  for (const [field, expected] of [
    ['displayName', listing.displayName],
    ['description', listing.longDescription],
    ['homepage', listing.websiteURL],
    ['documentationUrl', listing.websiteURL],
    ['supportUrl', listing.supportURL],
    ['privacyPolicyUrl', listing.privacyPolicyURL],
    ['termsOfServiceUrl', listing.termsOfServiceURL],
  ]) {
    assert.ok(expected, field);
    assert.equal(claude[field], expected, field);
  }
  // The Claude directory cuts off longer descriptions.
  assert.ok(claude.description.length <= 500, `${claude.description.length} characters`);
});

test('both plugins connect to the same MCP server', () => {
  const { url } = chatgptJson('mcp.json').mcpServers.powdercrawl;
  assert.deepEqual(json('.mcp.json'), { mcpServers: { powdercrawl: { type: 'http', url } } });
});

test('Claude can install the plugin folder on its own', () => {
  // Only this folder reaches users. The directory rejects symbolic links, and configuration
  // files for other tools unless Anthropic has verified the organization.
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => !entry.isDirectory());
  const paths = files.map((entry) => relative(root, join(entry.parentPath, entry.name)));
  assert.deepEqual(paths.toSorted(), [
    join('.claude-plugin', 'icon.png'),
    join('.claude-plugin', 'plugin.json'),
    '.mcp.json',
    'README.md',
    join('skills', 'powdercrawl', 'SKILL.md'),
  ]);
  for (const [index, path] of paths.entries()) {
    assert.ok(files[index].isFile(), path + ' must be a regular file');
    if (path.endsWith('.png')) continue;
    assert.doesNotMatch(readFileSync(join(root, path), 'utf8'), /staging|workers\.dev/i, path);
  }
});

test('the Claude texts hold nothing that stops the directory from accepting an update', () => {
  const flagged = [
    /\w+:\/\/|mailto:|www\./i,
    /\S@\S+\.\w/,
    /\b[\w-]+\.(?:com|org|net|jp|io|dev|app|id|md|top|sh)\b/i,
    /```|~~~/,
    /\][([]/,
    /<[^>]+>/,
    /&#?\w+;/,
    /\$\{?\w/,
    /\b(?:npm|npx|pip|brew|curl|wget|bash|sudo|install|download)\b/i,
    /`\/\w+`/,
  ];
  for (const path of ['README.md', join('skills', 'powdercrawl', 'SKILL.md')]) {
    const text = readFileSync(join(root, path), 'utf8');
    for (const pattern of flagged) assert.doesNotMatch(text, pattern, path);
  }
});

test('the Claude and ChatGPT skills cover the same MCP tools', () => {
  const path = 'skills/powdercrawl/SKILL.md';
  const tools = (url: URL) => {
    const names = readFileSync(url, 'utf8').match(/\b(?:get|search|find|list|compare|show)_[a-z_]+/g);
    return [...new Set(names)].sort();
  };
  const plugins = new URL('../../plugins/', import.meta.url);
  const claude = tools(new URL('powdercrawl/' + path, plugins));
  assert.ok(claude.length > 0);
  assert.deepEqual(claude, tools(new URL('chatgpt/' + path, plugins)));
});

test('both skills cover each optional cloud field for THE DAY', () => {
  for (const plugin of ['chatgpt', 'powdercrawl']) {
    const skill = readFileSync(new URL(`../../plugins/${plugin}/skills/powdercrawl/SKILL.md`, import.meta.url), 'utf8');
    assert.match(skill, /THE DAY/);
    assert.deepEqual(new Set(skill.match(/\bcloud_cover\w*\b/g)), new Set(cloudCoverVariables));
  }
});
