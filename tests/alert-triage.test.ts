import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ISSUE_LABEL,
  parseAlertGroup,
  plan,
  readResult,
  ruleLabel,
  schemaErrors,
  slackText,
} from '../scripts/alert-triage.mjs';

const firing = [
  {
    status: 'firing',
    labels: { alertname: 'Worker errors (production)', environment: 'production' },
    annotations: { summary: 'The production Worker logged a handled error.' },
    values: { A: 3, B: 1 },
    startsAt: '2026-12-16T01:00:00Z',
    generatorURL: 'https://example.grafana.net/alerting/grafana/powdercrawl-worker-errors-production/view?orgId=1',
  },
];
const group = parseAlertGroup('firing', JSON.stringify(firing));
const runUrl = 'https://github.com/codemountains/powdercrawl/actions/runs/1';
const answer = {
  classification: 'bug',
  confidence: 0.8,
  summary: 'D1 の書き込みで例外 <!channel>',
  cause: 'ingest の境界条件',
  evidence: [{ source: 'apps/worker/src/ingest/hourly.ts:42', finding: 'null を参照' }],
  next_steps: ['修正して再デプロイ'],
  issue_title: '時間別取り込みで null を参照する @someone',
  issue_body: '症状と原因',
};

test('the payload template sends workflow inputs that the workflow and the parser accept', () => {
  const template = readFileSync('infra/grafana/alert-triage-payload.tmpl', 'utf8');
  const workflow = readFileSync('.github/workflows/alert-triage.yml', 'utf8');
  for (const input of ['status', 'group_key', 'alerts']) {
    assert.match(template, new RegExp(`"${input}"`));
    assert.match(workflow, new RegExp(`\\n      ${input}:\\n`));
  }
  assert.equal(group.rule_uid, 'powdercrawl-worker-errors-production');
  assert.equal(group.environment, 'production');
  assert.throws(() => parseAlertGroup('pending', JSON.stringify(firing)));
  assert.throws(() => parseAlertGroup('firing', '[]'));
});

test('rule labels fit the GitHub limit and stay distinct for every rule UID', () => {
  const uids = [
    ...readFileSync('infra/grafana/tests/monitoring.tftest.hcl', 'utf8').matchAll(/"(powdercrawl-[a-z0-9-]+)"/g),
  ]
    .map(([, uid]) => uid)
    .filter((uid) => uid !== 'powdercrawl-cloudflare');
  const labels = uids.map(ruleLabel);
  assert.ok(labels.length >= 12);
  assert.ok(labels.every((label) => label.length <= 50 && label === `alert:${label.slice(6)}`));
  assert.equal(new Set(labels).size, new Set(uids).size);
});

test('the answer must match the schema given to Claude Code', () => {
  assert.deepEqual(schemaErrors(answer), []);
  assert.deepEqual(readResult(JSON.stringify({ is_error: false, structured_output: answer })), answer);
  assert.deepEqual(readResult(JSON.stringify({ result: JSON.stringify(answer) })), answer);
  assert.throws(
    () => readResult(JSON.stringify({ is_error: true, subtype: 'error_max_budget_usd' })),
    /error_max_budget/,
  );
  assert.deepEqual(schemaErrors({ ...answer, classification: 'fixed', extra: 1 }), [
    '$.classification must be one of bug, upstream, platform, capacity, configuration, transient, unknown',
    '$.extra is not allowed',
  ]);
  assert.deepEqual(schemaErrors({ ...answer, confidence: 2, evidence: [{ source: 'x' }] }), [
    '$.confidence is above 1',
    '$.evidence[0].finding is missing',
  ]);
});

test('Slack text cannot mention the channel and issues cannot mention users', () => {
  assert.equal(slackText('<!channel> & <@U1>'), '&lt;!channel&gt; &amp; &lt;@U1&gt;');
  const { slack, issue } = plan({ group, result: answer, createIssues: true, runUrl });
  assert.ok(!slack.includes('<!channel>'));
  assert.ok(issue);
  assert.ok(!/@someone/.test(issue.title));
  assert.deepEqual(issue.labels, [ISSUE_LABEL, 'alert:powdercrawl-worker-errors-production']);
  assert.match(issue.body, /未検証/);
});

test('issues are filed only for a confident bug when enabled', () => {
  assert.equal(plan({ group, result: answer, createIssues: false, runUrl }).issue, undefined);
  assert.match(plan({ group, result: answer, createIssues: false, runUrl }).slack, /ALERT_TRIAGE_CREATE_ISSUES/);
  assert.equal(plan({ group, result: { ...answer, confidence: 0.5 }, createIssues: true, runUrl }).issue, undefined);
  assert.equal(
    plan({ group, result: { ...answer, classification: 'upstream' }, createIssues: true, runUrl }).issue,
    undefined,
  );
  const filed = { number: 7, html_url: 'https://github.com/codemountains/powdercrawl/issues/7' };
  assert.match(plan({ group, result: answer, createIssues: true, runUrl, filed }).slack, /issues\/7\|Issue #7>/);
});

test('resolved, repeated and failed alerts are reported without an issue', () => {
  const resolved = parseAlertGroup('resolved', JSON.stringify([{ ...firing[0], status: 'resolved' }]));
  assert.match(plan({ group: resolved, createIssues: true, runUrl }).slack, /解消/);
  const existingIssue = { number: 3, html_url: 'https://github.com/codemountains/powdercrawl/issues/3' };
  const repeated = plan({ group, existingIssue, createIssues: true, runUrl });
  assert.match(repeated.slack, /再発火[\s\S]*#3/);
  assert.equal(repeated.issue, undefined);
  assert.match(plan({ group, createIssues: true, runUrl }).slack, /調査失敗/);
});
