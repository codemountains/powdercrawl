import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function syncOpenAIAppsChallenge(publicDir, token) {
  const directory = join(publicDir, '.well-known');
  const file = join(directory, 'openai-apps-challenge');
  if (!token) {
    await rm(file, { force: true });
    return;
  }
  if (/\s/u.test(token)) throw new Error('OPENAI_APPS_CHALLENGE must be a single token without whitespace.');
  await mkdir(directory, { recursive: true });
  await writeFile(file, token, 'utf8');
}
