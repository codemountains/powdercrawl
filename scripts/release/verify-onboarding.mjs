import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const skillPath = '/agent-onboarding/SKILL.md';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function verifyOnboarding(ctx) {
  const response = async (path, type) => {
    const res = await ctx.request(path);
    ctx.check('A1 status at ' + path, 200, res.status);
    ctx.check('A1 media type at ' + path, type, res.headers.get('content-type')?.split(';')[0]);
    return res;
  };
  const file = await readFile(new URL('../../apps/worker/public' + skillPath, import.meta.url));
  const source = execFileSync('git', ['show', 'HEAD:plugins/chatgpt/powdercrawl/skills/powdercrawl/SKILL.md']);
  const skill = Buffer.from(await (await response(skillPath, 'text/markdown')).arrayBuffer());
  ctx.check('A1 published asset matches checkout', digest(source), digest(file));
  ctx.check('A1 deployed skill SHA-256', digest(file), digest(skill));
  const instructions = skill.toString('utf8');
  ctx.check(
    'A1 skill endpoint when read on the site',
    '/mcp',
    /on a Powdercrawl site, use `([^`]+)`/.exec(instructions)?.[1],
  );
  ctx.check(
    'A1 skill guide on the endpoint host',
    '/en/docs/mcp',
    /English connection guide is at `([^`]+)`/.exec(instructions)?.[1],
  );
  const llms = await (await response('/llms.txt', 'text/plain')).text();
  ctx.check('A1 llms.txt title', '# Powdercrawl', llms.split('\n')[0]);
  for (const path of [skillPath, '/en/docs/mcp', '/en/stations.md']) {
    ctx.check('A1 llms.txt link to ' + path, true, llms.includes('](' + ctx.origin + path + ')'));
  }
  ctx.check(
    'A1 llms.txt endpoint',
    true,
    llms.split('\n').some((line) => line.endsWith('Streamable HTTP at ' + ctx.origin + '/mcp')),
  );
  for (const [path, lang, title] of [
    ['/docs/mcp', 'ja', 'MCP接続手順'],
    ['/en/docs/mcp', 'en', 'Connect via MCP'],
  ]) {
    const res = await response(path, 'text/html');
    ctx.check('A1 guide language at ' + path, lang, res.headers.get('content-language'));
    const html = await res.text();
    ctx.check('A1 guide heading at ' + path, true, html.includes('<h1>' + title + '</h1>'));
    ctx.check('A1 guide endpoint at ' + path, true, html.includes('<p>' + ctx.origin + '/mcp</p>'));
    ctx.check(
      'A1 guide skill link at ' + path,
      true,
      html.includes('href="' + skillPath + '"') || html.includes('href="' + ctx.origin + skillPath + '"'),
    );
  }
  // Read the connection example from the bytes the agent actually receives and match it to F3's SDK call.
  const example = /To check the connection, call `([^`]+)`[^\n]+\n\s*```json\s*\n([^`]+)```/.exec(instructions);
  ctx.check('A1 documented connection tool', 'search_stations', example?.[1]);
  const search = ctx.shared.onboardingSearch;
  if (!search) ctx.blocked('The documented connection check has no successful search_stations result from F3');
  ctx.check('A1 executed connection arguments', JSON.parse(example[2]), search.args);
  ctx.check(
    'A1 documented Hakuba result',
    true,
    search.result.stations.some((station) => station.id === '48141' && station.nameEn === 'Hakuba'),
  );
}
