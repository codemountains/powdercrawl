import { cp } from 'node:fs/promises';
import './build-station-search.mjs';

await cp(
  new URL('../plugins/powdercrawl/skills/powdercrawl/SKILL.md', import.meta.url),
  new URL('../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url),
);
