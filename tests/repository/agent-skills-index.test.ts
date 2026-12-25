import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { agentSkillsIndex } from '../../scripts/build/agent-skills-index.mjs';

test('the Agent Skills index lists the onboarding skill with its frontmatter and digest', async () => {
  const bytes = await readFile(new URL('../../plugins/powdercrawl/skills/powdercrawl/SKILL.md', import.meta.url));
  const index = agentSkillsIndex([{ url: '/agent-onboarding/SKILL.md', bytes }]);
  assert.equal(index.$schema, 'https://schemas.agentskills.io/discovery/0.2.0/schema.json');
  assert.equal(index.skills.length, 1);
  const [skill] = index.skills;
  assert.deepEqual(Object.keys(skill), ['name', 'type', 'description', 'url', 'digest']);
  assert.equal(skill.name, 'powdercrawl');
  assert.equal(skill.type, 'skill-md');
  assert.equal(skill.url, '/agent-onboarding/SKILL.md');
  assert.match(skill.description, /^Look up Japanese station observations/);
  assert.equal(skill.digest, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
  assert.match(skill.digest, /^sha256:[0-9a-f]{64}$/);
});

test('the Agent Skills index rejects a skill without valid frontmatter', () => {
  assert.throws(() => agentSkillsIndex([{ url: '/x.md', bytes: Buffer.from('# No frontmatter\n') }]));
  assert.throws(() =>
    agentSkillsIndex([{ url: '/x.md', bytes: Buffer.from('---\nname: Bad--Name\ndescription: x\n---\n') }]),
  );
});
