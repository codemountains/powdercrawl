import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { buildPluginArchive } from '../../scripts/package-chatgpt-plugin.mjs';

const skillPath = 'skills/powdercrawl/SKILL.md';
const pluginRoot = new URL('../../plugins/powdercrawl/', import.meta.url);

test('the personal ChatGPT ZIP binds the existing app and omits MCP server review cases', () => {
  const appId = 'asdk_app_fixture';
  const files = unzipSync(buildPluginArchive(appId));
  assert.deepEqual(Object.keys(files).sort(), ['.app.json', 'assets/powdercrawl-icon.png', 'plugin.json', skillPath]);
  const openai = JSON.parse(strFromU8(files['plugin.json'])).extensions['com.openai'];
  assert.equal(openai.apps, './.app.json');
  assert.equal(openai.review?.test_cases, undefined);
  assert.deepEqual(JSON.parse(strFromU8(files['.app.json'])), { apps: { powdercrawl: { id: appId } } });
});

test('the portable ZIP ships the source MCP connection and its review cases without an app binding', () => {
  const files = unzipSync(buildPluginArchive());
  assert.deepEqual(Object.keys(files).sort(), ['assets/powdercrawl-icon.png', 'mcp.json', 'plugin.json', skillPath]);
  const expectedMcp = new URL('../../plugins/powdercrawl/mcp.json', import.meta.url);
  assert.equal(strFromU8(files['mcp.json']), readFileSync(expectedMcp, 'utf8'));
  const manifest = JSON.parse(strFromU8(files['plugin.json']));
  const openai = manifest.extensions['com.openai'];
  assert.equal(manifest.apps, undefined);
  assert.equal(openai.interface.supportURL, 'https://powdercrawl.com/en/privacy#contact');
  assert.equal(openai.apps, undefined);
  assert.equal(openai.review.test_cases.positive.length, 5);
  assert.equal(openai.review.test_cases.negative.length, 3);
});

test('the plugin directory and both ZIPs contain the discoverable onboarding skill', () => {
  const manifest = JSON.parse(readFileSync(new URL('plugin.json', pluginRoot), 'utf8'));
  assert.equal(manifest.extensions['com.openai'].onboardingSkill, './' + skillPath);
  const skillSource = new URL(skillPath, pluginRoot);
  assert.ok(lstatSync(skillSource).isFile());
  const expected = readFileSync(skillSource);
  for (const appId of [undefined, 'asdk_app_fixture']) {
    const files = unzipSync(buildPluginArchive(appId));
    const openai = JSON.parse(strFromU8(files['plugin.json'])).extensions['com.openai'];
    assert.equal(openai.onboardingSkill, './' + skillPath);
    assert.deepEqual(Buffer.from(files[skillPath]), expected);
  }
});
