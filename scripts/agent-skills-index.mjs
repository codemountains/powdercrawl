import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const agentSkillsIndexPath = '/.well-known/agent-skills/index.json';
export const agentSkillsSchema = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json';

// Agent Skills Discovery RFC v0.2.0. The index lists each skill once, by the URL the site already
// links to, and the digest covers the exact bytes served there.
export function agentSkillsIndex(skills) {
  return {
    $schema: agentSkillsSchema,
    skills: skills.map(({ url, bytes }) => {
      const { name, description } = frontmatter(bytes.toString('utf8'));
      return {
        name,
        type: 'skill-md',
        description,
        url,
        digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      };
    }),
  };
}

export async function writeAgentSkillsIndex(publicDir, skills) {
  const file = join(publicDir, agentSkillsIndexPath);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, JSON.stringify(agentSkillsIndex(skills), null, 2) + '\n', 'utf8');
}

function frontmatter(markdown) {
  const block = /^---\n([\s\S]*?)\n---\n/u.exec(markdown)?.[1];
  if (!block) throw new Error('SKILL.md has no YAML frontmatter.');
  const field = (key) => new RegExp('^' + key + ':\\s*(.+)$', 'mu').exec(block)?.[1].trim();
  const name = field('name');
  const description = field('description');
  if (!name || !/^[a-z0-9]+(-[a-z0-9]+)*$/u.test(name) || name.length > 64) {
    throw new Error('SKILL.md name must be 1-64 lowercase letters, digits and single hyphens.');
  }
  if (!description || description.length > 1024) throw new Error('SKILL.md description must be 1-1024 characters.');
  return { name, description };
}
