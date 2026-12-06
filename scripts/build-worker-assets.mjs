import { cp, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { syncOpenAIAppsChallenge } from './openai-apps-challenge.mjs';
import './build-station-search.mjs';

const publicDir = fileURLToPath(new URL('../apps/worker/public/', import.meta.url));
// Static assets are served before the Worker can attach its response headers.
const staticHeaders = [
  '/.well-known/openai-apps-challenge',
  '  Content-Type: text/plain; charset=utf-8',
  '  Cache-Control: no-store',
];
if (!process.argv.includes('--production')) staticHeaders.push('/*', '  X-Robots-Tag: noindex, follow');
await writeFile(new URL('../apps/worker/public/_headers', import.meta.url), staticHeaders.join('\n') + '\n');
await syncOpenAIAppsChallenge(publicDir, process.env.OPENAI_APPS_CHALLENGE);
await cp(
  new URL('../plugins/powdercrawl/skills/powdercrawl/SKILL.md', import.meta.url),
  new URL('../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url),
);
// Keep the public logo URL stable for marketplace listings.
await cp(
  new URL('../plugins/powdercrawl/assets/powdercrawl-logo.png', import.meta.url),
  new URL('../apps/worker/public/brand/powdercrawl-logo.png', import.meta.url),
);
