import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkPullRequestBody, templateSections } from '../../scripts/pull-requests/check-body.mjs';

const template = readFileSync(new URL('../../.github/pull_request_template.md', import.meta.url), 'utf8');
const check = (body: string, changedFiles: string[] = [], localImage = (_path: string) => false) =>
  checkPullRequestBody(body, template, { changedFiles, localImage });
const screenshot = '![Station page after the change](https://github.com/user-attachments/assets/0f1e2d3c)';
const body = (screenshots = '') =>
  [
    '## Summary\n\nStation pages link to the status page.',
    '## Changes\n\n- Add the link to the footer.',
    '## Verification\n\n- `npm test`: passed',
    screenshots && `## Screenshots\n\n<details>\n<summary>Web screenshots</summary>\n\n${screenshots}\n\n</details>`,
  ]
    .filter(Boolean)
    .join('\n\n');

test('the template defines required and optional sections', () => {
  assert.deepEqual(templateSections(template), [
    { heading: 'Summary', optional: false },
    { heading: 'Changes', optional: false },
    { heading: 'Verification', optional: false },
    { heading: 'Impact and review notes', optional: true },
    { heading: 'Related issues', optional: true },
    { heading: 'Screenshots', optional: true },
  ]);
});

test('a body that fills the template passes, and the unfilled template does not', () => {
  assert.deepEqual(check(body()), { errors: [] });
  assert.deepEqual(check(body(screenshot)).errors, []);
  assert.ok(check(template).errors.length > 0);
});

test('sections follow the template: required, known, ordered and non-empty', () => {
  const { errors } = check(
    [
      'Intro line.',
      '## Changes\n\n- Add the link.',
      '## Summary\n\nLinks.',
      '## Testing\n\n- `npm test`',
      '## Related issues\n',
    ].join('\n\n'),
  );
  assert.deepEqual(errors, [
    'Start with the “Summary” section.',
    'Replace “Testing” with a template section: Summary, Changes, Verification, Impact and review notes, Related issues, Screenshots.',
    'Add the “Verification” section.',
    'Keep the sections in the template’s order, each once.',
    'Fill in or remove the empty “Related issues” section.',
  ]);
});

test('screenshots are uploaded, described and kept in the collapsed block', () => {
  assert.deepEqual(check(body('![Station page](.tmp/station.png)')).errors, [
    'Upload .tmp/station.png and reference it by its GitHub URL.',
  ]);
  assert.deepEqual(check(body('![](https://github.com/user-attachments/assets/1)')).errors, [
    'Describe https://github.com/user-attachments/assets/1 in its alt text.',
  ]);
  assert.deepEqual(check(body().replace('passed', `passed\n\n${screenshot}`)).errors, [
    'Move images into the Screenshots <details> block.',
  ]);
  assert.deepEqual(check(body(screenshot).replace('</summary>\n\n', '</summary>\n')).errors, [
    'Put screenshots inside the template’s <details> block, with a blank line after </summary>.',
  ]);
  assert.deepEqual(check(body('Before and after look the same.')).errors, [
    'Embed at least one screenshot inside <details>.',
  ]);
});

test('Markdown inside code fences is an example, not part of the body', () => {
  const example = '```md\n## Installation\n\n<!-- note -->\n![Logo](logo.png)\n```';
  assert.deepEqual(check(body().replace('passed', `passed\n\n${example}`)).errors, []);
  assert.deepEqual(check(body().replace('passed', 'passed\n\n~~~\n## Unclosed')).errors, []);
});

test('a local draft may reference images that gh --attach will upload', () => {
  const draft = body('![Station page](station.png)');
  assert.deepEqual(check(draft, [], (path) => path === 'station.png').errors, []);
  assert.deepEqual(check(draft, [], () => false).errors, ['Upload station.png and reference it by its GitHub URL.']);
});

test('web changes need screenshots unless the notes say users see no difference', () => {
  assert.deepEqual(check(body(), ['apps/worker/src/web/pages/guide.ts', 'tests/web/pages.test.ts']).errors, [
    'Web files changed (apps/worker/src/web/pages/guide.ts). Add screenshots, or write “No user-visible change” in Impact and review notes.',
  ]);
  assert.deepEqual(check(body(screenshot), ['apps/worker/public/home.css']).errors, []);
  const notes = `${body()}\n\n## Impact and review notes\n\nNo user-visible change: the renderer only moved.`;
  assert.deepEqual(check(notes, ['apps/worker/src/web/render/page.ts']).errors, []);
  assert.deepEqual(check(body(), ['apps/worker/src/ingest/hourly/schedule.ts']).errors, []);
});
