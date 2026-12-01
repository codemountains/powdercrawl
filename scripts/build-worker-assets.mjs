import { cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { syncOpenAIAppsChallenge } from './openai-apps-challenge.mjs';
import './build-station-search.mjs';

const publicDir = fileURLToPath(new URL('../apps/worker/public/', import.meta.url));
await syncOpenAIAppsChallenge(publicDir, process.env.OPENAI_APPS_CHALLENGE);
await cp(
  new URL('../plugins/powdercrawl/skills/powdercrawl/SKILL.md', import.meta.url),
  new URL('../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url),
);
