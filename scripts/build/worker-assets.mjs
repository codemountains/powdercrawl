import { cp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { agentSkillsIndexPath, writeAgentSkillsIndex } from './agent-skills-index.mjs';
import { syncOpenAIAppsChallenge } from './openai-apps-challenge.mjs';
import { securityTxtPath, writeSecurityTxt } from './security-txt.mjs';
import './place-search.mjs';
import './station-search.mjs';
import './viirs-map.mjs';

const publicDir = fileURLToPath(new URL('../../apps/worker/public/', import.meta.url));
// Static assets are served before the Worker can attach its response headers.
const staticHeaders = [
  '/.well-known/openai-apps-challenge',
  '  Content-Type: text/plain; charset=utf-8',
  '  Cache-Control: no-store',
  // RFC 9116 requires text/plain with a UTF-8 charset.
  securityTxtPath,
  '  Content-Type: text/plain; charset=utf-8',
  // Agent Skills Discovery clients in browsers fetch the index and then the skill it lists.
  // Both keep the default revalidation, so the digest never outlives the file it covers.
  agentSkillsIndexPath,
  '  Access-Control-Allow-Origin: *',
  '/agent-onboarding/SKILL.md',
  '  Access-Control-Allow-Origin: *',
  // The MCP App imports the same map modules as the website from a sandboxed iframe.
  '/viirs/*',
  '  Access-Control-Allow-Origin: *',
  '/weather-map/*',
  '  Access-Control-Allow-Origin: *',
];
if (!process.argv.includes('--production')) staticHeaders.push('/*', '  X-Robots-Tag: noindex, follow');
await writeFile(new URL('../../apps/worker/public/_headers', import.meta.url), staticHeaders.join('\n') + '\n');
await syncOpenAIAppsChallenge(publicDir, process.env.OPENAI_APPS_CHALLENGE);
await writeSecurityTxt(publicDir);
await cp(
  new URL('../../plugins/chatgpt/skills/powdercrawl/SKILL.md', import.meta.url),
  new URL('../../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url),
);
await writeAgentSkillsIndex(publicDir, [
  {
    url: '/agent-onboarding/SKILL.md',
    bytes: await readFile(new URL('../../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url)),
  },
]);
// Keep the public logo URL stable for marketplace listings.
await cp(
  new URL('../../plugins/chatgpt/assets/powdercrawl-logo.png', import.meta.url),
  new URL('../../apps/worker/public/brand/powdercrawl-logo.png', import.meta.url),
);
