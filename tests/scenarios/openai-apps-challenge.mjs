import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncOpenAIAppsChallenge } from '../../scripts/build/openai-apps-challenge.mjs';
import { localWorker } from '../support/local-worker.mjs';

export async function verifyOpenAIAppsChallenge() {
  const directory = await mkdtemp(join(tmpdir(), 'powdercrawl-challenge-'));
  try {
    await copyFile(new URL('../../apps/worker/public/_headers', import.meta.url), join(directory, '_headers'));
    for (const token of ['first-fixture-token', 'replacement-fixture-token', undefined]) {
      await syncOpenAIAppsChallenge(directory, token);
      // Each deployment indexes the current set of static assets before serving requests.
      const { runtime } = await localWorker(undefined, directory);
      try {
        const response = await runtime.dispatchFetch('https://powder.example/.well-known/openai-apps-challenge', {
          headers: { accept: 'text/plain' },
          redirect: 'manual',
        });
        assert.equal(response.status, token ? 200 : 404);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
        if (token) assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(token ?? ''));
      } finally {
        await runtime.dispose();
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
