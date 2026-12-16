// Steps of the alert triage workflow (.github/workflows/alert-triage.yml) around the read-only
// investigation: read the Grafana alert group, check the model's answer against its schema, and
// publish it to Slack and, for a bug, to a GitHub issue. The model never holds a write credential.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const WORK_DIR = '.tmp/alert-triage';
export const ISSUE_LABEL = 'alert-triage';
export const ISSUE_CONFIDENCE = 0.7;
const SCHEMA = JSON.parse(readFileSync(new URL('../.github/alert-triage/result.schema.json', import.meta.url), 'utf8'));
const CLASSIFICATIONS = {
  bug: '不具合',
  upstream: '気象庁データ',
  platform: '基盤',
  capacity: '容量',
  configuration: '設定',
  transient: '一時的',
  unknown: '不明',
};

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const stringMap = (value) =>
  isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, String(item)])) : {};

/** Parses the `alerts` workflow input built by infra/grafana/alert-triage-payload.tmpl. */
export function parseAlertGroup(status, alertsJson) {
  if (status !== 'firing' && status !== 'resolved') throw new Error(`Unexpected alert status: ${status}`);
  const alerts = JSON.parse(alertsJson);
  if (!Array.isArray(alerts) || alerts.length === 0) throw new Error('The alert group has no alerts');
  const normalized = alerts.map((alert) => ({
    status: String(alert?.status ?? status),
    labels: stringMap(alert?.labels),
    annotations: stringMap(alert?.annotations),
    values: isObject(alert?.values) ? alert.values : {},
    startsAt: String(alert?.startsAt ?? ''),
    generatorURL: String(alert?.generatorURL ?? ''),
  }));
  const primary = normalized.find((alert) => alert.status === status) ?? normalized[0];
  return {
    status,
    rule_uid: ruleUid(primary),
    title: primary.labels.alertname || 'Grafana alert',
    environment: primary.labels.environment ?? '',
    url: primary.generatorURL,
    alerts: normalized,
  };
}

/** The rule UID from the alert's Grafana link, which notifications keep while dropping internal labels. */
export function ruleUid(alert) {
  const match = /\/alerting\/grafana\/([A-Za-z0-9_-]+)\/view/.exec(alert.generatorURL);
  if (match) return match[1];
  return (alert.labels.alertname || 'unknown').toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/** GitHub limits label names to 50 characters. */
export const ruleLabel = (uid) => `alert:${uid}`.slice(0, 50);

/** Checks a value against the subset of JSON Schema that result.schema.json uses. */
export function schemaErrors(value, schema = SCHEMA, path = '$') {
  const errors = [];
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (schema.type && schema.type !== type) return [`${path} must be ${schema.type}`];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} must be one of ${schema.enum.join(', ')}`);
  if (type === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} is below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path} is above ${schema.maximum}`);
  }
  if (type === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength)
    errors.push(`${path} is longer than ${schema.maxLength}`);
  if (type === 'array') {
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      errors.push(`${path} has more than ${schema.maxItems} items`);
    for (const [index, item] of value.entries())
      errors.push(...schemaErrors(item, schema.items ?? {}, `${path}[${index}]`));
  }
  if (type === 'object') {
    for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${path}.${key} is missing`);
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties?.[key]) errors.push(...schemaErrors(item, schema.properties[key], `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key} is not allowed`);
    }
  }
  return errors;
}

/** Extracts the structured answer from `claude --print --output-format json`. */
export function readResult(output) {
  const envelope = JSON.parse(output);
  if (envelope.is_error) throw new Error(`Claude Code stopped: ${envelope.subtype ?? 'error'}`);
  return checkResult(
    envelope.structured_output ?? (typeof envelope.result === 'string' ? JSON.parse(envelope.result) : envelope.result),
  );
}

export function checkResult(result) {
  const errors = schemaErrors(result);
  if (errors.length > 0) throw new Error(`The answer does not match the schema: ${errors.join('; ')}`);
  return result;
}

/** Slack mrkdwn escaping, which also disables <!channel> and user mentions. */
export const slackText = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Keeps generated Markdown from mentioning GitHub users or teams. */
export const issueText = (text) => String(text).replace(/@(?=[A-Za-z0-9])/g, '@​');

const slackLink = (url, label) => (/^https:\/\/[^\s|<>]+$/.test(url) ? `<${url}|${slackText(label)}>` : '');
const heading = (group) => `${group.title}${group.environment ? ` (${group.environment})` : ''}`;

/**
 * Decides what to publish. Returns the Slack text and, when one is due, the issue to file.
 * `filed` is the issue once filed, for the Slack link.
 */
export function plan({ group, result, existingIssue, createIssues, runUrl, filed }) {
  const links = (issue) =>
    [slackLink(group.url, 'アラート'), slackLink(runUrl, '調査ログ'), issue].filter(Boolean).join(' · ');
  if (group.status === 'resolved') {
    return { slack: `:white_check_mark: *解消* ${slackText(heading(group))}\n${links()}` };
  }
  if (existingIssue) {
    const issue = slackLink(existingIssue.html_url, `#${existingIssue.number}`);
    return {
      slack: `:repeat: *再発火* ${slackText(heading(group))}\n既存の Issue で追跡中のため調査を省略しました。\n${links(issue)}`,
    };
  }
  if (!result) {
    return {
      slack: `:warning: *調査失敗* ${slackText(heading(group))}\n自動調査が結果を返しませんでした。ログを確認してください。\n${links()}`,
    };
  }

  const fileIssue =
    result.classification === 'bug' && result.confidence >= ISSUE_CONFIDENCE && result.issue_title.trim() !== '';
  const percent = Math.round(result.confidence * 100);
  const lines = [
    `:rotating_light: *${slackText(heading(group))}*: ${CLASSIFICATIONS[result.classification]}（確度 ${percent}%）`,
    slackText(result.summary),
    `*原因の見立て*\n${slackText(result.cause)}`,
  ];
  if (result.evidence.length > 0)
    lines.push(
      `*根拠*\n${result.evidence.map((item) => `• ${slackText(item.source)}: ${slackText(item.finding)}`).join('\n')}`,
    );
  if (result.next_steps.length > 0)
    lines.push(`*次の対応*\n${result.next_steps.map((step) => `• ${slackText(step)}`).join('\n')}`);
  if (fileIssue && !createIssues) lines.push('_Issue の自動作成は無効です（ALERT_TRIAGE_CREATE_ISSUES）。_');
  lines.push(links(filed ? slackLink(filed.html_url, `Issue #${filed.number}`) : ''));

  const issue =
    fileIssue && createIssues
      ? {
          title: issueText(result.issue_title),
          labels: [ISSUE_LABEL, ruleLabel(group.rule_uid)],
          body: [
            '> アラートの自動調査が作成した Issue です。内容は人が確認するまで未検証です。',
            '',
            `- アラート: [${issueText(heading(group))}](${group.url})`,
            `- 開始: ${group.alerts[0].startsAt}`,
            `- 確度: ${percent}%`,
            `- 調査ログ: ${runUrl}`,
            '',
            issueText(result.issue_body),
            '',
            '## 根拠',
            '',
            ...result.evidence.map((item) => `- ${issueText(item.source)}: ${issueText(item.finding)}`),
          ].join('\n'),
        }
      : undefined;
  return { slack: lines.join('\n\n'), issue };
}

async function github(path, init = {}) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'x-github-api-version': '2022-11-28',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path}: ${response.status}`);
  return response.json();
}

const openIssue = async (uid) =>
  (await github(`/issues?state=open&per_page=1&labels=${encodeURIComponent(ruleLabel(uid))}`))[0];

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function prepare() {
  const group = parseAlertGroup(process.env.STATUS, process.env.ALERTS);
  mkdirSync(WORK_DIR, { recursive: true });
  writeFileSync(`${WORK_DIR}/alert.json`, `${JSON.stringify(group, null, 2)}\n`);
  const issue = group.status === 'firing' ? await openIssue(group.rule_uid) : undefined;
  output('rule_uid', group.rule_uid);
  output('issue_number', issue?.number ?? '');
  output('investigate', String(group.status === 'firing' && !issue));
}

function result(path) {
  try {
    // Base64 keeps the model's text on one output line.
    output('result', Buffer.from(JSON.stringify(readResult(readFileSync(path, 'utf8')))).toString('base64'));
  } catch (error) {
    console.log(`::warning::${error instanceof Error ? error.message : error}`);
  }
}

async function report() {
  const env = process.env;
  const group = parseAlertGroup(env.STATUS, env.ALERTS);
  const result = env.RESULT ? checkResult(JSON.parse(Buffer.from(env.RESULT, 'base64').toString('utf8'))) : undefined;
  const existingIssue = env.ISSUE_NUMBER ? await github(`/issues/${Number(env.ISSUE_NUMBER)}`) : undefined;
  const createIssues = env.CREATE_ISSUES === 'true';
  const context = { group, result, existingIssue, createIssues, runUrl: env.RUN_URL };
  const decision = plan(context);

  let slack = decision.slack;
  if (decision.issue) {
    // Another run may have filed one since the investigation started.
    const current = await openIssue(group.rule_uid);
    let issue = current;
    if (current) {
      await github(`/issues/${current.number}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: decision.issue.body }),
      });
    } else {
      issue = await github('/issues', { method: 'POST', body: JSON.stringify(decision.issue) });
    }
    slack = plan({ ...context, filed: issue }).slack;
  }

  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\`\`\`\n${slack}\n\`\`\`\n`);
  if (!env.SLACK_WEBHOOK_URL) {
    console.log('::warning::ALERT_TRIAGE_SLACK_WEBHOOK_URL is not set. The report is in the run summary.');
    return;
  }
  const response = await fetch(env.SLACK_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: slack, unfurl_links: false }),
  });
  if (!response.ok) throw new Error(`Slack: ${response.status}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, path] = process.argv.slice(2);
  if (command === 'prepare') await prepare();
  else if (command === 'result') result(path);
  else if (command === 'report') await report();
  else throw new Error('Usage: alert-triage.mjs prepare | result <claude.json> | report');
}
