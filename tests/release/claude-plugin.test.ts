import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root = fileURLToPath(new URL('../../plugins/powdercrawl/', import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const chatgptJson = (path: string) =>
  JSON.parse(readFileSync(new URL('../../plugins/chatgpt/' + path, import.meta.url), 'utf8'));

test('the Claude manifest matches the ChatGPT listing', () => {
  const claude = json('.claude-plugin/plugin.json');
  const chatgpt = chatgptJson('plugin.json');
  const listing = chatgpt.extensions['com.openai'].interface;
  for (const field of ['name', 'version', 'description', 'author', 'repository']) {
    assert.ok(chatgpt[field], field);
    assert.deepEqual(claude[field], chatgpt[field], field);
  }
  for (const [field, expected] of [
    ['displayName', listing.displayName],
    ['homepage', listing.websiteURL],
    ['documentationUrl', listing.websiteURL],
    ['supportUrl', listing.supportURL],
    ['privacyPolicyUrl', listing.privacyPolicyURL],
    ['termsOfServiceUrl', listing.termsOfServiceURL],
  ]) {
    assert.ok(expected, field);
    assert.equal(claude[field], expected, field);
  }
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

test('the Claude listing icon is a square PNG of a size the directory accepts', () => {
  const { width, height } = PNG.sync.read(readFileSync(join(root, '.claude-plugin', 'icon.png')));
  assert.equal(width, height);
  assert.ok(width >= 512 && width <= 2048, `${width}px`);
});
