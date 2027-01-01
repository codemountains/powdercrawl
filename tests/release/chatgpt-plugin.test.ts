import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { buildPluginArchive } from '../../scripts/release/package-chatgpt-plugin.mjs';

const skillPath = 'skills/powdercrawl/SKILL.md';
const composerIconPath = 'assets/powdercrawl-icon.png';
const logoPath = 'assets/powdercrawl-logo.png';
const plugins = new URL('../../plugins/', import.meta.url);
const sources = {
  'mcp.json': new URL('chatgpt/mcp.json', plugins),
  'plugin.json': new URL('chatgpt/plugin.json', plugins),
  [skillPath]: new URL('chatgpt/' + skillPath, plugins),
};
const production = 'https://powdercrawl.com';
const staging = 'https://staging.example';
const supportURL = production + '/en/privacy#contact';

test('the personal ChatGPT ZIP binds the existing app and omits MCP server review cases', () => {
  const appId = 'asdk_app_fixture';
  const files = unzipSync(buildPluginArchive(appId, undefined, staging));
  assert.deepEqual(Object.keys(files).sort(), ['.app.json', composerIconPath, logoPath, 'plugin.json', skillPath]);
  const openai = JSON.parse(strFromU8(files['plugin.json'])).extensions['com.openai'];
  assert.equal(openai.interface.displayName, 'Powdercrawl (Staging)');
  assert.equal(openai.onboardingSkill, './' + skillPath);
  assert.equal(openai.apps, './.app.json');
  assert.equal(openai.review?.test_cases, undefined);
  assert.deepEqual(JSON.parse(strFromU8(files['.app.json'])), { apps: { powdercrawl: { id: appId } } });
  assert.ok(strFromU8(files[skillPath]).includes(staging + '/mcp'));
  assert.throws(() => buildPluginArchive(appId, 'production'));
});

for (const [environment, origin, displayName] of [
  ['production', production, 'Powdercrawl'],
  ['staging', staging, 'Powdercrawl (Staging)'],
] as const) {
  test(`the ${environment} portable ZIP connects to its own MCP and lists the matching website`, () => {
    const files = unzipSync(buildPluginArchive(undefined, environment, staging + '/'));
    assert.deepEqual(Object.keys(files).sort(), [composerIconPath, logoPath, 'mcp.json', 'plugin.json', skillPath]);
    const { mcpServers } = JSON.parse(strFromU8(files['mcp.json']));
    assert.deepEqual(Object.keys(mcpServers), ['powdercrawl']);
    assert.deepEqual(mcpServers.powdercrawl, {
      type: 'streamable-http',
      url: origin + '/mcp',
      extensions: { 'com.openai': { auth: { type: 'none' } } },
    });
    const manifest = JSON.parse(strFromU8(files['plugin.json']));
    const openai = manifest.extensions['com.openai'];
    assert.equal(manifest.apps, undefined);
    assert.equal(openai.apps, undefined);
    assert.equal(openai.interface.displayName, displayName);
    for (const [index, prompt] of openai.interface.defaultPrompt.entries()) {
      assert.ok(prompt.length <= 128, `Conversation starter ${index + 1} exceeds 128 characters`);
    }
    assert.equal(openai.interface.logo, './' + logoPath);
    assert.equal(openai.interface.composerIcon, './' + composerIconPath);
    assert.deepEqual(openai.interface.capabilities, ['Read']);
    assert.equal(openai.interface.websiteURL, origin + '/en/docs/mcp');
    assert.equal(openai.interface.privacyPolicyURL, origin + '/en/privacy');
    assert.equal(openai.interface.termsOfServiceURL, origin + '/en/terms');
    assert.equal(openai.interface.supportURL, supportURL);
    assert.ok(
      openai.review.test_cases.positive.some(
        (example: { tools_triggered: string }) => example.tools_triggered === 'get_weather_forecast',
      ),
    );
    const skill = strFromU8(files[skillPath]);
    assert.ok(
      openai.review.test_cases.positive.some(
        (example: { tools_triggered: string }) => example.tools_triggered === 'get_nearby_snow',
      ),
    );
    assert.match(skill, /get_nearby_snow/);
    assert.match(skill, /show_weather_map/);
    assert.ok(
      openai.review.test_cases.positive.some(
        (example: { tools_triggered: string }) => example.tools_triggered === 'show_weather_map',
      ),
    );
    assert.match(skill, /show_snow_cover/);
    assert.ok(
      openai.review.test_cases.positive.some(
        (example: { tools_triggered: string }) => example.tools_triggered === 'show_snow_cover',
      ),
    );
    assert.match(skill, /get_weather_forecast/);
    assert.match(skill, /compare_places/);
    assert.ok(
      openai.review.test_cases.positive.some((example: { tools_triggered: string }) =>
        example.tools_triggered.includes('compare_places'),
      ),
    );
    assert.ok(skill.includes('https://open-meteo.com/'));
    assert.ok(skill.includes('https://creativecommons.org/licenses/by/4.0/'));
    assert.ok(openai.review.test_cases.negative.length > 0);
    assert.equal(openai.onboardingSkill, './' + skillPath);
    assert.ok(strFromU8(files[skillPath]).includes(origin + '/mcp'));
    if (environment === 'production') {
      for (const [path, source] of Object.entries(sources)) {
        assert.deepEqual(Buffer.from(files[path]), readFileSync(source));
        assert.doesNotMatch(strFromU8(files[path]), /staging|workers\.dev/i, path);
      }
    }
  });
}

test('staging ZIPs require an HTTPS origin', () => {
  for (const value of [
    '',
    'invalid',
    'http://staging.example',
    staging + '/mcp',
    staging + '/?q=1',
    staging + '/#fragment',
    'https://user:pass@staging.example',
  ]) {
    assert.throws(() => buildPluginArchive(undefined, 'staging', value), /POWDERCRAWL_URL/, value);
  }
});

test('the CLI writes each package to its own output path', (t) => {
  // Run in a fresh project so the developer's personal staging ZIP is never overwritten.
  const tmp = fileURLToPath(new URL('../../.tmp/', import.meta.url));
  mkdirSync(tmp, { recursive: true });
  const root = mkdtempSync(join(tmp, 'chatgpt-zip-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, 'scripts', 'release', 'package-chatgpt-plugin.mjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL('../../scripts/release/package-chatgpt-plugin.mjs', import.meta.url), script);
  mkdirSync(join(root, 'plugins'));
  for (const name of ['chatgpt', 'powdercrawl']) {
    symlinkSync(new URL(name + '/', plugins), join(root, 'plugins', name), 'dir');
  }

  const appId = 'asdk_app_fixture';
  const { version } = JSON.parse(readFileSync(sources['plugin.json'], 'utf8'));
  const env = { ...process.env };
  delete env.POWDERCRAWL_URL;
  const outputDir = join(root, 'plugins', 'dist', 'chatgpt');
  for (const [args, filename, expected] of [
    [[], `powdercrawl-${version}.zip`, buildPluginArchive(undefined, 'production')],
    [['--staging'], `powdercrawl-staging-${version}.zip`, buildPluginArchive(undefined, 'staging', staging)],
    [['--app-id', appId], `powdercrawl-staging-personal-${version}.zip`, buildPluginArchive(appId, undefined, staging)],
    [
      ['--staging', '--app-id', appId],
      `powdercrawl-staging-personal-${version}.zip`,
      buildPluginArchive(appId, undefined, staging),
    ],
  ] as const) {
    const output = join(outputDir, filename);
    const printed = execFileSync(process.execPath, [script, ...args], {
      cwd: root,
      env: args.length ? { ...env, POWDERCRAWL_URL: staging } : env,
      encoding: 'utf8',
    });
    assert.equal(printed.trim(), output);
    assert.deepEqual(readFileSync(output), Buffer.from(expected));
  }
  const missing = spawnSync(process.execPath, [script, '--staging'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /POWDERCRAWL_URL/);
  assert.deepEqual(readdirSync(outputDir).sort(), [
    `powdercrawl-${version}.zip`,
    `powdercrawl-staging-${version}.zip`,
    `powdercrawl-staging-personal-${version}.zip`,
  ]);
});
