import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { lockDown } from './guest.ts';
import { BehaviorSandbox, SCRIPT_RULES, scriptIssue, type SandboxWorker } from './host.ts';
import type { GuestToHost, ScriptSnapshot } from './protocol.ts';

/** Starts the real guest in a Node worker thread. */
function createWorker(): SandboxWorker {
  const worker = new Worker(new URL('../../tests/support/node-guest-worker.ts', import.meta.url));
  const adapter: SandboxWorker = {
    postMessage: (message) => {
      worker.postMessage(message);
    },
    terminate: () => {
      void worker.terminate();
    },
    onMessage: null,
    onError: null,
  };
  worker.on('message', (message: GuestToHost) => adapter.onMessage?.(message));
  worker.on('error', (error) => adapter.onError?.(error));
  return adapter;
}

const INIT = { pins: ['OUT', 'IN'], props: { gain: 2 }, seed: 42 };
const snapshot = (overrides: Partial<ScriptSnapshot> = {}): ScriptSnapshot => ({
  time: 0,
  pins: { OUT: { voltage: 0, level: false }, IN: { voltage: 3.3, level: true } },
  controls: { temperature: 21.5 },
  ...overrides,
});

let sandbox: BehaviorSandbox;
function start(options?: { callbackBudgetMs?: number }): BehaviorSandbox {
  sandbox = new BehaviorSandbox(createWorker, options);
  return sandbox;
}
afterEach(() => {
  sandbox.dispose();
});

/** Loads a script and runs one callback, expecting both to succeed. */
async function run(
  source: string,
  callback: 'init' | 'onPinChange' | 'onControl' | 'tick' | 'onReset' = 'init',
  args: unknown[] = [],
) {
  const box = start();
  const loaded = await box.load('U1', source, INIT);
  expect(loaded, JSON.stringify(loaded)).toMatchObject({ status: 'loaded' });
  const outcome = await box.call('U1', callback, args, snapshot());
  if (outcome.status !== 'ok') throw new Error(`callback failed: ${JSON.stringify(outcome)}`);
  return outcome;
}

describe('BehaviorSandbox: loading a script', () => {
  it('reports the callbacks the script defines', async () => {
    const outcome = await start().load(
      'U1',
      'export default { init(ctx) {}, onPinChange(ctx, pin) {}, tick(ctx, dt) {} }',
      INIT,
    );

    expect(outcome).toEqual({ status: 'loaded', callbacks: ['init', 'onPinChange', 'tick'] });
  });

  it.each([
    ['a syntax error', 'export default { init(ctx) { ', /SyntaxError/],
    ['no default export', 'export const part = {};', /must "export default" an object/],
    [
      'a default export that is not an object',
      'export default 42;',
      /must "export default" an object/,
    ],
    [
      'no callbacks at all',
      'export default { helper() {} };',
      /defines none of the callbacks init, onPinChange/,
    ],
    [
      'a callback that is not a function',
      'export default { init: 5 };',
      /"init" must be a function/,
    ],
    [
      'an error while the module loads',
      'throw new Error("boom"); export default {};',
      /Error: boom/,
    ],
  ])('rejects %s', async (_, source, message) => {
    const outcome = await start().load('U1', source, INIT);

    expect(outcome.status).toBe('error');
    if (outcome.status === 'error') expect(outcome.message).toMatch(message);
  });

  it('keeps two instances of the same script apart', async () => {
    const source =
      'let count = 0; export default { init(ctx) { count += 1; ctx.state.count = count; } }';
    const box = start();
    await box.load('A', source, INIT);
    await box.load('B', source, INIT);
    await box.call('A', 'init', [], snapshot());
    await box.call('A', 'init', [], snapshot());
    const b = await box.call('B', 'init', [], snapshot());

    expect(b).toMatchObject({ status: 'ok', state: { count: 1 } });
  });

  it('starts a script loaded again under the same key from a fresh module', async () => {
    const source =
      'let count = 0; export default { init(ctx) { count += 1; ctx.state.count = count; } }';
    const box = start();
    await box.load('U1', source, INIT);
    await box.call('U1', 'init', [], snapshot());
    box.unload('U1');
    await box.load('U1', source, INIT);
    const again = await box.call('U1', 'init', [], snapshot());

    expect(again).toMatchObject({ status: 'ok', state: { count: 1 } });
  });

  it('fails a call to a script that was never loaded or was unloaded', async () => {
    const box = start();
    expect(await box.call('ghost', 'init', [], snapshot())).toEqual({
      status: 'error',
      message: 'no script is loaded for "ghost"',
    });
    await box.load('U1', 'export default { init() {} }', INIT);
    box.unload('U1');
    expect((await box.call('U1', 'init', [], snapshot())).status).toBe('error');
  });
});

describe('BehaviorSandbox: what a script can do through ctx (SPEC 9)', () => {
  it('drives pins and records each request in order', async () => {
    const { effects } = await run(`export default {
      init(ctx) {
        const out = ctx.pin('OUT');
        out.mode('output');
        out.write(1);
        out.writeAnalog(1.65);
        ctx.pin('IN').pull('up');
        ctx.pin('IN').watch({ edge: 'rising' });
      }
    }`);

    expect(effects).toEqual([
      { kind: 'pinMode', pin: 'OUT', mode: 'output' },
      { kind: 'pinWrite', pin: 'OUT', level: true },
      { kind: 'pinAnalog', pin: 'OUT', volts: 1.65 },
      { kind: 'pinPull', pin: 'IN', pull: 'up' },
      { kind: 'watch', pin: 'IN', options: { edge: 'rising' } },
    ]);
  });

  it('reads pin voltages and levels, properties, controls and time from the snapshot', async () => {
    const { state } = await run(`export default {
      init(ctx) {
        ctx.state.voltage = ctx.pin('IN').voltage;
        ctx.state.level = ctx.pin('IN').read();
        ctx.state.gain = ctx.prop.gain;
        ctx.state.temperature = ctx.ctl.temperature;
        ctx.state.time = ctx.time;
      }
    }`);

    expect(state).toEqual({ voltage: 3.3, level: true, gain: 2, temperature: 21.5, time: 0 });
  });

  it('passes callback arguments and keeps state between calls', async () => {
    const box = start();
    await box.load(
      'U1',
      `export default {
        onControl(ctx, id, value) { ctx.state.last = id + '=' + value; ctx.state.calls = (ctx.state.calls ?? 0) + 1; },
        tick(ctx, dt) { ctx.state.dt = dt; }
      }`,
      INIT,
    );
    await box.call('U1', 'onControl', ['temperature', 30], snapshot());
    await box.call('U1', 'onControl', ['temperature', 31], snapshot());
    const outcome = await box.call('U1', 'tick', [0.001], snapshot());

    expect(outcome).toMatchObject({
      status: 'ok',
      state: { last: 'temperature=31', calls: 2, dt: 0.001 },
    });
  });

  it('schedules work on simulation time with ctx.after and ctx.setTickPeriod', async () => {
    const box = start();
    await box.load(
      'U1',
      `export default {
        init(ctx) {
          ctx.setTickPeriod(0.01);
          ctx.after(0.002, () => { ctx.pin('OUT').write(1); ctx.state.firedAt = ctx.time; });
        }
      }`,
      INIT,
    );
    const first = await box.call('U1', 'init', [], snapshot({ time: 1 }));
    expect(first).toMatchObject({
      status: 'ok',
      effects: [
        { kind: 'tickPeriod', seconds: 0.01 },
        { kind: 'timer', timerId: 1, at: 1.002 },
      ],
    });

    // The simulation calls back when that time comes; the script sees the new time.
    const fired = await box.call('U1', 'timer', [1], snapshot({ time: 1.002 }));
    expect(fired).toMatchObject({
      status: 'ok',
      effects: [{ kind: 'pinWrite', pin: 'OUT', level: true }],
      state: { firedAt: 1.002 },
    });
    // A timer fires once.
    expect(await box.call('U1', 'timer', [1], snapshot({ time: 2 }))).toMatchObject({
      effects: [],
    });
  });

  it('logs and raises issues', async () => {
    const { effects } = await run(`export default {
      init(ctx) {
        ctx.log('humidity', { percent: 40 }, 3);
        ctx.raise({ ruleId: 'DHT22-TOO-FAST', severity: 'error', title: 'Polled too often', explanation: 'Wait 2 s.', suggestion: 'Slow down.' });
        ctx.raise({});
      }
    }`);

    expect(effects).toEqual([
      { kind: 'log', text: 'humidity {"percent":40} 3' },
      {
        kind: 'issue',
        ruleId: 'DHT22-TOO-FAST',
        severity: 'error',
        title: 'Polled too often',
        explanation: 'Wait 2 s.',
        suggestion: 'Slow down.',
      },
      {
        kind: 'issue',
        ruleId: 'PART-SCRIPT-ISSUE',
        severity: 'warning',
        title: 'The part reported a problem',
        explanation: '',
        suggestion: '',
      },
    ]);
  });

  it('gives repeatable random numbers from the seed', async () => {
    const source =
      'export default { init(ctx) { ctx.state.values = [ctx.random(), ctx.random(), ctx.random()]; } }';
    const first = await run(source);
    sandbox.dispose();
    const second = await run(source);
    const values = first.state.values as number[];

    expect(second.state.values).toEqual(values);
    expect(new Set(values).size).toBe(3);
    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it.each([
    ['an unknown pin', "ctx.pin('VCC')", /the part has no pin "VCC" \(pins: OUT, IN\)/],
    [
      'an invalid pin mode',
      "ctx.pin('OUT').mode('fast')",
      /pin mode must be one of input, output, open_drain, analog, hi_z/,
    ],
    [
      'a non-numeric analog write',
      "ctx.pin('OUT').writeAnalog('high')",
      /writeAnalog\(\) needs a number of volts/,
    ],
    ['an invalid pull', "ctx.pin('OUT').pull('sideways')", /pull\(\) takes 'up', 'down' or 'none'/],
    [
      'a negative delay',
      'ctx.after(-1, () => {})',
      /ctx\.after\(seconds, fn\) needs a non-negative number and a function/,
    ],
    ['a zero tick period', 'ctx.setTickPeriod(0)', /needs a positive number/],
    [
      'a protocol helper that is not built yet',
      "ctx.onewire('DATA', {})",
      /ctx\.onewire is not available in this build yet/,
    ],
    [
      'its own exception',
      "throw new RangeError('humidity out of range')",
      /RangeError: humidity out of range/,
    ],
  ])('reports %s as an error of that call, and carries on', async (_, body, message) => {
    const box = start();
    await box.load(
      'U1',
      `export default { init(ctx) { ${body}; }, tick(ctx) { ctx.state.alive = true; } }`,
      INIT,
    );

    const outcome = await box.call('U1', 'init', [], snapshot());
    expect(outcome.status).toBe('error');
    if (outcome.status === 'error') expect(outcome.message).toMatch(message);

    expect(await box.call('U1', 'tick', [0.001], snapshot())).toMatchObject({
      status: 'ok',
      state: { alive: true },
    });
  });

  it('refuses state that is not plain data', async () => {
    const box = start();
    await box.load('U1', 'export default { init(ctx) { ctx.state.fn = () => 1; } }', INIT);

    expect(await box.call('U1', 'init', [], snapshot())).toEqual({
      status: 'error',
      message: 'ctx.state must hold plain data only (numbers, text, lists, objects)',
    });
  });
});

describe('BehaviorSandbox: what a script cannot do (SPEC 9)', () => {
  it.each([
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'importScripts',
    'setTimeout',
    'setInterval',
    'setImmediate',
    'Worker',
    'BroadcastChannel',
    'MessageChannel',
    'process',
    'require',
    'Buffer',
    'performance',
    'navigator',
  ])('has no %s', async (name) => {
    const { state } = await run(
      `export default { init(ctx) { ctx.state.type = typeof globalThis[${JSON.stringify(name)}]; } }`,
    );

    expect(state.type).toBe('undefined');
  });

  it('cannot reach a removed capability through the global prototype chain either', async () => {
    const { state } = await run(`export default {
      init(ctx) {
        const found = [];
        for (let holder = globalThis; holder !== null; holder = Object.getPrototypeOf(holder)) {
          for (const name of ['fetch', 'setTimeout', 'process', 'Worker']) {
            if (Object.getOwnPropertyDescriptor(holder, name)?.value !== undefined) found.push(name);
          }
        }
        ctx.state.found = found;
      }
    }`);

    expect(state.found).toEqual([]);
  });

  it.each([
    ['Date.now()', 'Date.now()', /Date\.now\(\) is not available in a part script: use ctx\.time/],
    ['new Date()', 'new Date()', /new Date\(\) is not available in a part script: use ctx\.time/],
    ['Date()', 'Date()', /Date\(\) is not available in a part script/],
    [
      'Math.random()',
      'Math.random()',
      /Math\.random\(\) is not available in a part script: use ctx\.random\(\)/,
    ],
  ])('refuses %s, which would make runs unrepeatable', async (_, expression, message) => {
    const box = start();
    await box.load('U1', `export default { init(ctx) { ${expression}; } }`, INIT);
    const outcome = await box.call('U1', 'init', [], snapshot());

    expect(outcome.status).toBe('error');
    if (outcome.status === 'error') expect(outcome.message).toMatch(message);
  });

  it('still allows dates that do not read the clock', async () => {
    const { state } = await run(
      'export default { init(ctx) { ctx.state.year = new Date(86400000 * 366).getUTCFullYear(); } }',
    );

    expect(state.year).toBe(1971);
  });

  it('stops a script that never returns, and says so', async () => {
    const box = start({ callbackBudgetMs: 150 });
    await box.load('U1', 'export default { init(ctx) { for (;;) {} } }', INIT);
    const started = Date.now();

    const outcome = await box.call('U1', 'init', [], snapshot());

    expect(outcome).toEqual({ status: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(box.stopped).toBe(true);
    // Everything queued behind it is refused instead of hanging.
    expect(await box.call('U1', 'init', [], snapshot())).toEqual({
      status: 'error',
      message: 'a part script ran for too long and the sandbox was stopped',
    });
  });

  it('works again after a restart', async () => {
    const box = start({ callbackBudgetMs: 150 });
    await box.load('BAD', 'export default { init(ctx) { for (;;) {} } }', INIT);
    await box.call('BAD', 'init', [], snapshot());

    box.restart();
    expect(box.stopped).toBe(false);
    await box.load('GOOD', 'export default { init(ctx) { ctx.state.ok = true; } }', INIT);

    expect(await box.call('GOOD', 'init', [], snapshot())).toMatchObject({
      status: 'ok',
      state: { ok: true },
    });
  });

  it('serves requests one at a time, in the order they were made', async () => {
    const box = start();
    await box.load(
      'U1',
      'export default { tick(ctx, n) { ctx.state.seen = [...(ctx.state.seen ?? []), n]; } }',
      INIT,
    );

    const outcomes = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => box.call('U1', 'tick', [n], snapshot())),
    );

    expect(outcomes[4]).toMatchObject({ status: 'ok', state: { seen: [1, 2, 3, 4, 5] } });
  });
});

describe('lockDown', () => {
  it('removes the forbidden names from an object and from its prototypes', () => {
    const base = { fetch: () => 'network', keep: 1 };
    const global = Object.create(base) as Record<string, unknown>;
    global.setTimeout = () => 0;
    global.console = 'kept';

    const removed = lockDown(global);

    expect(removed.sort()).toEqual(['fetch', 'setTimeout']);
    expect(global.fetch).toBeUndefined();
    expect(base.fetch).toBeUndefined();
    expect(global.setTimeout).toBeUndefined();
    expect(global.console).toBe('kept');
    expect(base.keep).toBe(1);
  });
});

describe('scriptIssue', () => {
  it('describes a timeout with the rule id of SPEC 9', () => {
    const issue = scriptIssue('U3', { status: 'timeout' }, 'in onPinChange');

    expect(issue.ruleId).toBe(SCRIPT_RULES.timeout);
    expect(issue.ruleId).toBe('PART-SCRIPT-TIMEOUT');
    expect(issue.severity).toBe('error');
    expect(issue.targets.parts).toEqual(['U3']);
    expect(issue.explanation).toContain('did not finish in onPinChange within its time budget');
  });

  it('describes a script error with what the script said', () => {
    const issue = scriptIssue(
      'U3',
      { status: 'error', message: 'TypeError: x is not a function' },
      'in init',
    );

    expect(issue.ruleId).toBe('PART-SCRIPT-ERROR');
    expect(issue.explanation).toContain('TypeError: x is not a function');
  });
});
