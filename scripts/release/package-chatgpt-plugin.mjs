import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { zipSync } from 'fflate';

const productionOrigin = 'https://powdercrawl.com';

export function buildPluginArchive(
  appId,
  environment = appId ? 'staging' : 'production',
  stagingUrl = process.env.POWDERCRAWL_URL,
) {
  if (environment !== 'staging' && environment !== 'production') {
    throw new Error('Unknown plugin environment: ' + environment);
  }
  if (appId && environment === 'production') {
    throw new Error('The production plugin must declare its own MCP server.');
  }
  const source = new URL('../../plugins/chatgpt/', import.meta.url);
  const shared = new URL('../../plugins/powdercrawl/', import.meta.url);
  const icon = 'assets/powdercrawl-icon.png';
  const logo = 'assets/powdercrawl-logo.png';
  const skill = 'skills/powdercrawl/SKILL.md';
  const files = {
    'plugin.json': readFileSync(new URL('plugin.json', source)),
    [skill]: readFileSync(new URL(skill, shared)),
    [icon]: readFileSync(new URL(icon, source)),
    [logo]: readFileSync(new URL(logo, source)),
  };
  if (!appId) {
    files['mcp.json'] = readFileSync(new URL('mcp.json', source));
  }
  if (environment === 'staging') {
    const url = URL.parse(stagingUrl);
    if (url?.protocol !== 'https:' || url.href !== url.origin + '/') {
      throw new Error('Set POWDERCRAWL_URL to the HTTPS origin of the staging deployment.');
    }
    const stagingUrls = (text) => text.replaceAll(productionOrigin, () => url.origin);
    const manifest = JSON.parse(files['plugin.json']);
    const openai = manifest.extensions['com.openai'];
    const listing = openai.interface;
    listing.displayName += ' (Staging)';
    for (const field of ['websiteURL', 'privacyPolicyURL', 'termsOfServiceURL']) {
      listing[field] = stagingUrls(listing[field]);
    }
    files[skill] = Buffer.from(stagingUrls(files[skill].toString('utf8')));
    if (appId) {
      openai.apps = './.app.json';
      // Plugin Creator accepts MCP review cases only for packages declaring their own server.
      delete openai.review.test_cases;
      files['.app.json'] = Buffer.from(JSON.stringify({ apps: { powdercrawl: { id: appId } } }, null, 2) + '\n');
    } else {
      files['mcp.json'] = Buffer.from(stagingUrls(files['mcp.json'].toString('utf8')));
    }
    files['plugin.json'] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  }
  return zipSync(files, { mtime: new Date(2000, 0, 1) });
}

if (import.meta.main) {
  let options;
  try {
    options = parseArgs({ options: { staging: { type: 'boolean' }, 'app-id': { type: 'string' } } }).values;
    if (
      options['app-id'] !== undefined &&
      !/^(?:asdk_app_|connector_|templated_apps_)[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(options['app-id'])
    ) {
      throw new Error('Invalid app ID.');
    }
  } catch (error) {
    console.error(error.message);
    console.error('Usage: node scripts/release/package-chatgpt-plugin.mjs [--staging] [--app-id <verified-app-id>]');
    process.exit(1);
  }

  const directory = new URL('../../plugins/dist/chatgpt/', import.meta.url);
  const appId = options['app-id'];
  const environment = options.staging || appId ? 'staging' : 'production';
  const name = environment === 'staging' ? 'powdercrawl-staging' : 'powdercrawl';
  const { version } = JSON.parse(readFileSync(new URL('../../plugins/chatgpt/plugin.json', import.meta.url), 'utf8'));
  const filename = name + (appId ? '-personal' : '') + '-' + version + '.zip';
  const output = new URL(filename, directory);
  const temporary = new URL(filename + '.' + process.pid + '.tmp', directory);
  mkdirSync(directory, { recursive: true });
  writeFileSync(temporary, buildPluginArchive(appId, environment));
  renameSync(temporary, output);
  console.log(fileURLToPath(output));
}
