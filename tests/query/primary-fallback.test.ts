import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';

type Send = () => Promise<string>;
const never: Send = () => new Promise(() => {});
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A binding whose session and primary answer separately. The sends are recorded in order. */
function setup(t: TestContext, session: Send, primary: Send = async () => 'primary') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'log', () => {});
  const warnings = t.mock.method(console, 'warn', () => {});
  const sent: string[] = [];
  const target = (name: string, send: Send) => {
    const answer = async () => {
      sent.push(name);
      return { results: [{ from: await send() }], meta: { rows_read: 1 } };
    };
    // Each statement names its database, so a batch that mixes the two fails.
    return {
      prepare: () => ({ name, bind: () => ({ name, all: answer }) }),
      batch: async (statements: { name: string }[]) => {
        assert.deepEqual(new Set(statements.map((statement) => statement.name)), new Set([name]));
        return [await answer()];
      },
    };
  };
  const db = { ...target('primary', primary), withSession: () => target('session', session) };
  const data = new SnowData(db as unknown as D1Database, 'https://powder.example');
  const read = async () => (await data.read<{ from: string }>('test', 'SELECT 1'))[0].from;
  const batch = async () =>
    (await data.batch<{ from: string }>('test', (db) => [db.prepare('SELECT 1')]))[0].results[0].from;
  return { data, sent, read, batch, warnings };
}

test('a prompt answer from the session never reaches the primary', async (t) => {
  const { read, batch, sent, warnings } = setup(t, async () => 'session');
  assert.equal(await read(), 'session');
  assert.equal(await batch(), 'session');
  t.mock.timers.tick(60_000);
  await flush();
  assert.deepEqual(sent, ['session', 'session']);
  assert.equal(warnings.mock.callCount(), 0);
});

for (const kind of ['read', 'batch'] as const) {
  test(`a stalled ${kind} is answered by the primary, and later ones go straight there`, async (t) => {
    const setupResult = setup(t, never);
    const { sent, data, warnings } = setupResult;
    const pending = setupResult[kind]();
    t.mock.timers.tick(1999);
    await flush();
    assert.deepEqual(sent, ['session']);
    t.mock.timers.tick(1);
    assert.equal(await pending, 'primary');
    assert.equal(await setupResult[kind](), 'primary');
    assert.deepEqual(sent, ['session', 'primary', 'primary']);
    assert.equal(data.rowsRead, 2);
    assert.deepEqual(
      warnings.mock.calls.map((call) => JSON.parse(call.arguments[0])),
      [{ operation: 'query.primary_fallback', query: 'test' }],
    );
  });
}

test('a slow session still wins when the primary is slower or fails', async (t) => {
  for (const primary of [never, () => Promise.reject(new Error('primary failed'))]) {
    await t.test(primary === never ? 'slower' : 'fails', async (t) => {
      const session = Promise.withResolvers<string>();
      const { read } = setup(t, () => session.promise, primary);
      const pending = read();
      t.mock.timers.tick(2000);
      await flush();
      session.resolve('session');
      assert.equal(await pending, 'session');
    });
  }
});

test('the client pays for one read when both databases answer', async (t) => {
  const session = Promise.withResolvers<string>();
  const { read, data, sent } = setup(t, () => session.promise);
  const pending = read();
  t.mock.timers.tick(2000);
  assert.equal(await pending, 'primary');
  session.resolve('session');
  await flush();
  assert.deepEqual(sent, ['session', 'primary']);
  assert.equal(data.rowsRead, 1);
});

for (const kind of ['read', 'batch'] as const) {
  test(`a ${kind} that fails at once with a transient error is answered by the primary`, async (t) => {
    const message = 'D1_ERROR: D1 DB is overloaded. Requests queued for too long.';
    const setupResult = setup(t, () => Promise.reject(new Error(message)));
    const { sent, data, warnings } = setupResult;
    assert.equal(await setupResult[kind](), 'primary');
    assert.equal(await setupResult[kind](), 'primary');
    assert.deepEqual(sent, ['session', 'primary', 'primary']);
    assert.equal(data.rowsRead, 2);
    assert.deepEqual(
      warnings.mock.calls.map((call) => JSON.parse(call.arguments[0])),
      [{ operation: 'query.primary_fallback', query: 'test', error: message }],
    );
  });
}

test('when the session fails at once and the primary fails too, the session error is reported', async (t) => {
  const { read, sent } = setup(
    t,
    () => Promise.reject(new Error('D1_ERROR: Network connection lost.')),
    () => Promise.reject(new Error('primary failed')),
  );
  await assert.rejects(read(), { message: 'D1_ERROR: Network connection lost.' });
  assert.deepEqual(sent, ['session', 'primary']);
});

test('an early permanent session error is reported without asking the primary', async (t) => {
  const { read, sent } = setup(t, () => Promise.reject(new Error('no such table')));
  await assert.rejects(read(), { message: 'no such table' });
  assert.deepEqual(sent, ['session']);
});

test('when both fail, the session error is reported', async (t) => {
  const session = Promise.withResolvers<string>();
  const { read } = setup(
    t,
    () => session.promise,
    () => Promise.reject(new Error('primary failed')),
  );
  const pending = read();
  t.mock.timers.tick(2000);
  await flush();
  session.reject(new Error('D1_ERROR: Network connection lost'));
  await assert.rejects(pending, { message: 'D1_ERROR: Network connection lost' });
});
