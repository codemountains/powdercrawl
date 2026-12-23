import { cp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { agentSkillsIndexPath, writeAgentSkillsIndex } from './agent-skills-index.mjs';
import { syncOpenAIAppsChallenge } from './openai-apps-challenge.mjs';
import { securityTxtPath, writeSecurityTxt } from './security-txt.mjs';
import './build-place-search.mjs';
import './build-station-search.mjs';

const publicDir = fileURLToPath(new URL('../apps/worker/public/', import.meta.url));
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
];
if (!process.argv.includes('--production')) staticHeaders.push('/*', '  X-Robots-Tag: noindex, follow');
await writeFile(new URL('../apps/worker/public/_headers', import.meta.url), staticHeaders.join('\n') + '\n');
await syncOpenAIAppsChallenge(publicDir, process.env.OPENAI_APPS_CHALLENGE);
await writeSecurityTxt(publicDir);
await cp(
  new URL('../plugins/chatgpt/powdercrawl/skills/powdercrawl/SKILL.md', import.meta.url),
  new URL('../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url),
);
await writeAgentSkillsIndex(publicDir, [
  {
    url: '/agent-onboarding/SKILL.md',
    bytes: await readFile(new URL('../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url)),
  },
]);
// Keep the public logo URL stable for marketplace listings.
await cp(
  new URL('../plugins/chatgpt/powdercrawl/assets/powdercrawl-logo.png', import.meta.url),
  new URL('../apps/worker/public/brand/powdercrawl-logo.png', import.meta.url),
);
