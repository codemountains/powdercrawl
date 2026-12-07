// Checks a pull request description against .github/pull_request_template.md.
//   node scripts/check-pr-body.mjs .tmp/pr-body.md        a draft; local images must exist, changed files come from git
//   PR_BODY="$body" CHANGED_FILES="$files" node scripts/check-pr-body.mjs   the posted body (CI)
// Errors exit with 1.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Each `## Heading` in the template with its guidance comment. Guidance that says
// "Omit this section" marks the section optional.
export function templateSections(template) {
  return [...template.matchAll(/^## (.+)\n+<!--([\s\S]*?)-->/gm)].map(([, heading, guidance]) => ({
    heading: heading.trim(),
    optional: /Omit this section/.test(guidance),
  }));
}

// Blanks fenced code blocks, keeping offsets, so examples inside them are not parsed as Markdown.
function outsideCode(body) {
  return body.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, (block) =>
    block.replace(/[^\n]/g, ' '),
  );
}

function sections(body) {
  const headings = [...outsideCode(body).matchAll(/^## (.+)$/gm)];
  return {
    preamble: body.slice(0, headings[0]?.index ?? body.length).trim(),
    parts: headings.map((match, index) => ({
      heading: match[1].trim(),
      content: body.slice(match.index + match[0].length, headings[index + 1]?.index ?? body.length).trim(),
    })),
  };
}

const image = /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)|<img\b[^>]*>/g;
const webPaths = /^apps\/worker\/(src\/web|public)\//;
const noVisibleChange = /\bno user-visible change\b/i;

// `localImage(path)` tells whether a draft's local image exists; `gh pr create --attach` uploads it.
export function checkPullRequestBody(text, template, { changedFiles = [], localImage = () => false } = {}) {
  const body = text.replace(/\r\n/g, '\n');
  const expected = templateSections(template);
  const known = expected.map(({ heading }) => heading);
  const { preamble, parts } = sections(body);
  const errors = [];

  const prose = outsideCode(body);
  if (prose.includes('<!--')) errors.push('Remove the template’s instructional comments.');
  if (preamble) errors.push(`Start with the “${known[0]}” section.`);
  for (const { heading } of parts) {
    if (!known.includes(heading)) errors.push(`Replace “${heading}” with a template section: ${known.join(', ')}.`);
  }
  for (const { heading, optional } of expected) {
    if (!optional && !parts.some((part) => part.heading === heading)) errors.push(`Add the “${heading}” section.`);
  }
  const order = parts.map(({ heading }) => known.indexOf(heading)).filter((index) => index >= 0);
  if (order.some((index, position) => position > 0 && index <= order[position - 1])) {
    errors.push('Keep the sections in the template’s order, each once.');
  }
  for (const { heading, content } of parts) {
    if (!content) errors.push(`Fill in or remove the empty “${heading}” section.`);
  }

  const screenshots = parts.find(({ heading }) => heading === 'Screenshots');
  const details = screenshots?.content.match(/<details>\s*<summary>[^<]*<\/summary>\n\n([\s\S]*?)<\/details>/);
  if (screenshots && !details) {
    errors.push('Put screenshots inside the template’s <details> block, with a blank line after </summary>.');
  }
  if (details && !details[1].match(image)) errors.push('Embed at least one screenshot inside <details>.');
  for (const [tag, alt, src] of prose.matchAll(image)) {
    const source = src ?? tag.match(/\bsrc="([^"]*)"/)?.[1] ?? '';
    const text = alt ?? tag.match(/\balt="([^"]*)"/)?.[1] ?? '';
    if (!/^https:\/\//.test(source) && !localImage(source)) {
      errors.push(`Upload ${source || 'the image'} and reference it by its GitHub URL.`);
    }
    if (!text.trim()) errors.push(`Describe ${source || 'the image'} in its alt text.`);
  }
  if (prose.replace(/<details>[\s\S]*?<\/details>/g, '').match(image)) {
    errors.push('Move images into the Screenshots <details> block.');
  }

  // Web changes need screenshots unless the author states that users see no difference.
  const web = changedFiles.filter((path) => webPaths.test(path));
  const notes = parts.find(({ heading }) => heading === 'Impact and review notes')?.content ?? '';
  if (web.length && !screenshots && !noVisibleChange.test(notes)) {
    const listed = web.slice(0, 3).join(', ') + (web.length > 3 ? ` and ${web.length - 3} more` : '');
    errors.push(
      `Web files changed (${listed}). Add screenshots, or write “No user-visible change” in Impact and review notes.`,
    );
  }
  return { errors };
}

// Files a local branch changes, committed or not, against origin/main or else main.
function branchChanges() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  for (const base of ['origin/main', 'main']) {
    try {
      return git('diff', '--name-only', git('merge-base', 'HEAD', base).trim())
        .split('\n')
        .filter(Boolean);
    } catch {}
  }
  return [];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const template = readFileSync(new URL('../.github/pull_request_template.md', import.meta.url), 'utf8');
  const draft = process.argv[2];
  const body = draft ? readFileSync(draft, 'utf8') : (process.env.PR_BODY ?? '');
  const { errors } = checkPullRequestBody(body, template, {
    changedFiles: process.env.CHANGED_FILES?.split('\n').filter(Boolean) ?? branchChanges(),
    // Like `gh --attach`, resolve from the draft's directory, then the working directory.
    localImage: (path) => Boolean(draft) && [dirname(draft), '.'].some((base) => existsSync(resolve(base, path))),
  });
  for (const message of errors) {
    console.log(process.env.GITHUB_ACTIONS ? `::error title=PR description::${message}` : `error: ${message}`);
  }
  if (errors.length) process.exitCode = 1;
}
