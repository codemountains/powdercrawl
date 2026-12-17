#!/usr/bin/env node
// Drive an isolated local Powdercrawl instance for verification. Run from the repository root:
//   node .claude/skills/verify-powdercrawl/scripts/pc.mjs <command> [args]
// Scratch state lives in .tmp/verify-runs/<run>; evidence in .tmp/verify-evidence/<run> survives `stop`.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../../../..');
const runsDir = join(root, '.tmp/verify-runs');
const evidenceRoot = join(root, '.tmp/verify-evidence');
const wrangler = join(root, 'node_modules/.bin/wrangler');
const [command, ...args] = process.argv.slice(2);
const run = process.env.PC_RUN ?? 'default';
const runDir = join(runsDir, run);
const stateDir = join(runDir, 'state');
const instanceFile = join(runDir, 'instance.json');
const evidenceDir = join(evidenceRoot, run);

const instance = () => {
  if (!existsSync(instanceFile)) fail(`No instance for run "${run}". Run launch first.`);
  return JSON.parse(readFileSync(instanceFile, 'utf8'));
};
const base = () => `http://localhost:${instance().port}`;
function fail(message) {
  console.error('FAIL ' + message);
  process.exit(1);
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function freePort() {
  return new Promise((ok) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
}
function d1(sql) {
  const out = execFileSync(
    wrangler,
    ['d1', 'execute', 'DB', '--local', '--persist-to', stateDir, '--json', '--command', sql],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return JSON.parse(out)[0].results;
}
function save(name, content) {
  mkdirSync(evidenceDir, { recursive: true });
  const path = join(evidenceDir, name);
  writeFileSync(path, content);
  console.log('evidence ' + path);
  return path;
}
const slug = (text) => text.replace(/^\//, '').replace(/[^\w.-]+/g, '_') || 'root';

const commands = {
  async launch() {
    if (existsSync(instanceFile) && alive(instance().pid)) fail(`Run "${run}" is already up at ${base()}.`);
    mkdirSync(runDir, { recursive: true });
    // Migrations include the station master, so an empty state dir becomes a usable site.
    execFileSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', stateDir], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, CI: '1' },
    });
    const port = Number(process.env.PC_PORT) || (await freePort());
    const inspectorPort = await freePort();
    const log = join(runDir, 'wrangler.log');
    const child = spawn(
      wrangler,
      [
        'dev',
        '-c',
        'wrangler.jsonc',
        '-c',
        'apps/heartbeat/wrangler.jsonc',
        '--local',
        '--test-scheduled',
        '--ip',
        '127.0.0.1',
        '--port',
        String(port),
        '--inspector-port',
        String(inspectorPort),
        '--persist-to',
        stateDir,
      ],
      { cwd: root, detached: true, stdio: ['ignore', openSync(log, 'a'), openSync(log, 'a')] },
    );
    child.unref();
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    writeFileSync(instanceFile, JSON.stringify({ pid: child.pid, port, commit, log, startedAt: new Date() }, null, 2));
    for (let i = 0; i < 120; i++) {
      await delay(1000);
      if (!alive(child.pid)) fail(`wrangler exited during startup. See ${log}`);
      try {
        const response = await fetch(`http://localhost:${port}/en/stations/48141`);
        if (response.ok && (await response.text()).includes('Hakuba')) {
          console.log(`READY http://localhost:${port} run=${run} pid=${child.pid} commit=${commit}`);
          return;
        }
      } catch {}
    }
    fail(`No usable page after 120 s. See ${log}`);
  },

  async ingest() {
    // The previous full hour of real JMA hourly CSVs and AMeDAS snowfall, as docs/operations.md describes.
    const hour = (Math.floor(Date.now() / 3_600_000) - 1) * 3_600_000;
    for (const [cron, minute] of [
      ['0,5,10,53,55 * * * *', 53],
      ['7,20,27,30,40,47,50,54 * * * *', 54],
    ]) {
      const query = new URLSearchParams({ cron, time: String(hour + minute * 60_000) });
      const response = await fetch(`${base()}/cdn-cgi/local/scheduled?${query}`);
      console.log(cron, response.status, await response.text());
      if (!response.ok) process.exitCode = 1;
    }
    const [{ rows, latest }] = d1('SELECT count(*) AS rows, max(observed_at) AS latest FROM observations');
    console.log(`observations rows=${rows} latest=${latest ? new Date(latest).toISOString() : 'none'}`);
    if (!rows) fail('Ingest stored no observations. Check the wrangler log for upstream errors.');
  },

  async doctor() {
    const { pid, port, commit, log } = instance();
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const checks = [];
    checks.push(['process up', alive(pid), `pid ${pid}`]);
    let owner = '';
    try {
      owner = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim();
    } catch {}
    const ownPids = execFileSync('pgrep', ['-g', String(pid)], { encoding: 'utf8' })
      .trim()
      .split('\n');
    checks.push([
      'port owned by this run',
      owner.split('\n').some((p) => ownPids.includes(p)),
      `port ${port} pids ${owner || 'none'}`,
    ]);
    checks.push(['source matches HEAD', commit === head, `launched at ${commit}, HEAD ${head}`]);
    let page = 0;
    try {
      page = (await fetch(`http://localhost:${port}/en`)).status;
    } catch {}
    checks.push(['home page serves', page === 200, `GET /en ${page}`]);
    const [{ rows }] = d1('SELECT count(*) AS rows FROM observations');
    checks.push(['observations present', rows > 0, `${rows} rows (run ingest if 0)`]);
    for (const [name, ok, detail] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`);
    console.log(`log ${log}`);
    if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
  },

  async fetch() {
    const [path, ...headers] = args;
    const init = { redirect: 'manual', headers: Object.fromEntries(headers.map((h) => h.split(/:\s*/, 2))) };
    const response = await fetch(base() + path, init);
    const body = await response.text();
    const head = [`GET ${path}`, `${response.status}`, ...[...response.headers].map(([k, v]) => `${k}: ${v}`)].join(
      '\n',
    );
    save(`fetch-${slug(path)}.txt`, head + '\n\n' + body);
    console.log(head);
    console.log(body.slice(0, 2000));
  },

  async mcp() {
    const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
    const [tool, input = '{}'] = args;
    const client = new Client({ name: 'verify-powdercrawl', version: '1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(base() + '/mcp')));
    try {
      const result = tool
        ? await client.callTool({ name: tool, arguments: JSON.parse(input) })
        : await client.listTools();
      const text = JSON.stringify(result, null, 2);
      save(`mcp-${tool ?? 'list-tools'}.json`, text);
      console.log(tool ? text.slice(0, 4000) : result.tools.map(({ name }) => name).join('\n'));
      if (result.isError) process.exitCode = 1;
    } finally {
      await client.close();
    }
  },

  async browser() {
    // browser <path> [--fill <selector>=<text>] [--click <selector>] [--press <key>] [--wait <selector>] [--width <px>] [--as <name>]
    const { chromium } = await import('playwright-core');
    const path = args[0];
    const name = args.includes('--as') ? args[args.indexOf('--as') + 1] : slug(path);
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
      const width = Number(args[args.indexOf('--width') + 1]) || 1280;
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
      await page.goto(base() + path, { waitUntil: 'networkidle' });
      for (let i = 1; i < args.length; i += 2) {
        const [flag, value] = [args[i], args[i + 1]];
        if (flag === '--fill') {
          const at = value.indexOf('=');
          await page.locator(value.slice(0, at)).fill(value.slice(at + 1));
        } else if (flag === '--press') await page.keyboard.press(value);
        else if (flag === '--click') await page.locator(value).first().click();
        else if (flag === '--wait') await page.locator(value).first().waitFor();
      }
      await page.waitForLoadState('networkidle');
      save(`browser-${name}.aria.txt`, `URL ${page.url()}\n\n` + (await page.locator('body').ariaSnapshot()));
      await page.screenshot({ path: save(`browser-${name}.png`, ''), fullPage: true });
      console.log(`url ${page.url()}`);
      if (errors.length) {
        save(`browser-${name}.errors.txt`, errors.join('\n'));
        console.log('page errors:\n' + errors.join('\n'));
      }
    } finally {
      await browser.close();
    }
  },

  async sql() {
    console.log(JSON.stringify(d1(args[0]), null, 2));
  },

  async stop() {
    if (!existsSync(instanceFile)) return console.log(`Nothing to stop for run "${run}".`);
    const { pid } = instance();
    // Kill the process group launch started (wrangler and its workerd children), never by name.
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {}
    for (let i = 0; i < 20 && alive(pid); i++) await delay(250);
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
    rmSync(runDir, { recursive: true, force: true });
    console.log(`stopped run "${run}"; evidence kept in ${evidenceDir}`);
  },
};

if (!commands[command]) {
  console.log(
    'usage: pc.mjs launch|ingest|doctor|fetch <path> [Header: v]|mcp [tool] [json]|browser <path> [...]|sql <query>|stop',
  );
  process.exit(command ? 1 : 0);
}
await commands[command]();
