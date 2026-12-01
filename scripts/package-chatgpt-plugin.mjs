import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

export function buildPluginArchive(appId) {
  const source = new URL('../plugins/powdercrawl/', import.meta.url);
  const icon = 'assets/powdercrawl-icon.png';
  const files = {
    'plugin.json': readFileSync(new URL('plugin.json', source)),
    'skills/powdercrawl/SKILL.md': readFileSync(new URL('../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url)),
    [icon]: readFileSync(new URL(icon, source)),
  };
  if (appId) {
    const manifest = JSON.parse(files['plugin.json']);
    const openai = manifest.extensions['com.openai'];
    openai.apps = './.app.json';
    // Plugin Creator accepts MCP review cases only for packages declaring their own server.
    delete openai.review.test_cases;
    files['plugin.json'] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    files['.app.json'] = Buffer.from(JSON.stringify({ apps: { powdercrawl: { id: appId } } }, null, 2) + '\n');
  } else {
    files['mcp.json'] = readFileSync(new URL('mcp.json', source));
  }
  return zipSync(files, { mtime: new Date(2000, 0, 1) });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const appId = args[1];
  if (args.length && (args.length !== 2 || args[0] !== '--app-id' ||
      !/^(?:asdk_app_|connector_|templated_apps_)[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(appId))) {
    console.error('Usage: node scripts/package-chatgpt-plugin.mjs [--app-id <verified-app-id>]');
    process.exit(1);
  }

  const directory = new URL('../.tmp/', import.meta.url);
  const filename = appId ? 'powdercrawl-staging-personal.zip' : 'powdercrawl-staging.zip';
  const output = new URL(filename, directory);
  const temporary = new URL(filename + '.' + process.pid + '.tmp', directory);
  mkdirSync(directory, { recursive: true });
  writeFileSync(temporary, buildPluginArchive(appId));
  renameSync(temporary, output);
  console.log(fileURLToPath(output));
}
