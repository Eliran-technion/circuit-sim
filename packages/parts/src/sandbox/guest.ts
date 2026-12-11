/**
 * The code that runs inside the sandbox Worker (docs/SPEC.md, section 9).
 *
 * `startGuest` first takes away what a behavior script must not have (network, timers,
 * storage, the clock, randomness, the ability to start more workers), then waits for the
 * simulation to send scripts and callback invocations. A script never touches the
 * circuit directly: what it asks for is collected as a list of effects and sent back.
 *
 * This file must work in a browser Worker and in a Node worker thread, so it uses no
 * API of either beyond what it is handed.
 */
import {
  SCRIPT_CALLBACKS,
  type GuestToHost,
  type HostToGuest,
  type PinMode,
  type ScriptCallback,
  type ScriptEffect,
  type ScriptSnapshot,
} from './protocol.ts';

export interface GuestPort {
  post(message: GuestToHost): void;
  onMessage(handler: (message: HostToGuest) => void): void;
}

/** Globals removed before any script loads. A missing name is simply skipped. */
const FORBIDDEN_GLOBALS = [
  // network
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'EventSource',
  'WebTransport',
  'RTCPeerConnection',
  'importScripts',
  // other threads and channels
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
  'MessageChannel',
  'postMessage',
  'close',
  // storage
  'indexedDB',
  'caches',
  'localStorage',
  'sessionStorage',
  // wall-clock timers: scripts use ctx.after() and tick(), which run on simulation time
  'setTimeout',
  'setInterval',
  'setImmediate',
  'clearTimeout',
  'clearInterval',
  'clearImmediate',
  'requestAnimationFrame',
  'performance',
  // the host environment
  'navigator',
  'location',
  'process',
  'require',
  'module',
  'Buffer',
  'Deno',
  'Bun',
] as const;

/**
 * Removes the capabilities a script must not have from a global object, including from
 * the prototypes it inherits them from. Returns the names that were actually present.
 */
export function lockDown(global: object): string[] {
  const removed: string[] = [];
  for (const name of FORBIDDEN_GLOBALS) {
    let found = false;
    for (
      let holder: object | null = global;
      holder !== null;
      holder = Object.getPrototypeOf(holder) as object | null
    ) {
      if (Object.prototype.hasOwnProperty.call(holder, name)) {
        found = true;
        // Returns false, without throwing, when the property is not configurable;
        // it is shadowed below in that case.
        Reflect.deleteProperty(holder, name);
      }
    }
    try {
      Object.defineProperty(global, name, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {
      // Already pinned by the platform; nothing more can be done from here.
    }
    if (found) removed.push(name);
  }

  // Wall-clock time and unseeded randomness would make a simulation unrepeatable.
  const RealDate = Date;
  const date = (global as { Date?: DateConstructor }).Date;
  if (date !== undefined) {
    const guarded = new Proxy(RealDate, {
      construct(target, args: unknown[]) {
        if (args.length === 0) {
          throw new Error('new Date() is not available in a part script: use ctx.time');
        }
        return Reflect.construct(target, args) as object;
      },
      apply() {
        throw new Error('Date() is not available in a part script: use ctx.time');
      },
      get(target, key, receiver) {
        if (key === 'now') {
          return () => {
            throw new Error('Date.now() is not available in a part script: use ctx.time');
          };
        }
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    Object.defineProperty(global, 'Date', { value: guarded, writable: false, configurable: false });
  }
  Object.defineProperty(Math, 'random', {
    value: () => {
      throw new Error('Math.random() is not available in a part script: use ctx.random()');
    },
    writable: false,
    configurable: false,
  });
  return removed;
}

/** A small, fast, seeded random generator (mulberry32). */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EMPTY_SNAPSHOT: ScriptSnapshot = { time: 0, pins: {}, controls: {} };
const PIN_MODES: readonly string[] = ['input', 'output', 'open_drain', 'analog', 'hi_z'];
const NOT_YET = ['i2c', 'spi', 'uart', 'onewire', 'pwm', 'display', 'audio'] as const;

type Callbacks = Partial<Record<ScriptCallback, (...args: unknown[]) => unknown>>;

/** One loaded script with everything its `ctx` refers to. */
class GuestInstance {
  readonly callbacks: Callbacks;
  readonly ctx: Record<string, unknown>;
  state: Record<string, unknown> = {};
  private snapshot: ScriptSnapshot = EMPTY_SNAPSHOT;
  private effects: ScriptEffect[] = [];
  private readonly timers = new Map<number, () => unknown>();
  private nextTimerId = 1;

  constructor(
    callbacks: Callbacks,
    pins: readonly string[],
    props: Readonly<Record<string, unknown>>,
    seed: number,
  ) {
    this.callbacks = callbacks;
    const pinIds = new Set(pins);
    const pinObjects = new Map<string, object>();
    const push = (effect: ScriptEffect): void => {
      this.effects.push(effect);
    };
    const pin = (id: unknown): object => {
      if (typeof id !== 'string' || !pinIds.has(id)) {
        throw new Error(`the part has no pin "${String(id)}" (pins: ${pins.join(', ')})`);
      }
      let object = pinObjects.get(id);
      if (object === undefined) {
        const current = (): { voltage: number; level: boolean | null } =>
          this.snapshot.pins[id] ?? { voltage: 0, level: null };
        object = Object.freeze({
          get voltage(): number {
            return current().voltage;
          },
          read: (): boolean | null => current().level,
          mode: (mode: unknown): void => {
            if (typeof mode !== 'string' || !PIN_MODES.includes(mode)) {
              throw new Error(
                `pin mode must be one of ${PIN_MODES.join(', ')}, got ${String(mode)}`,
              );
            }
            push({ kind: 'pinMode', pin: id, mode: mode as PinMode });
          },
          write: (level: unknown): void => {
            push({ kind: 'pinWrite', pin: id, level: Boolean(level) });
          },
          writeAnalog: (volts: unknown): void => {
            if (typeof volts !== 'number' || !Number.isFinite(volts)) {
              throw new Error(`writeAnalog() needs a number of volts, got ${String(volts)}`);
            }
            push({ kind: 'pinAnalog', pin: id, volts });
          },
          pull: (direction: unknown): void => {
            if (direction !== 'up' && direction !== 'down' && direction !== 'none') {
              throw new Error(`pull() takes 'up', 'down' or 'none', got ${String(direction)}`);
            }
            push({ kind: 'pinPull', pin: id, pull: direction });
          },
          watch: (options: unknown): void => {
            push({
              kind: 'watch',
              pin: id,
              options: typeof options === 'object' && options !== null ? { ...options } : {},
            });
          },
        });
        pinObjects.set(id, object);
      }
      return object;
    };

    const ctx: Record<string, unknown> = {
      pin,
      prop: Object.freeze({ ...props }),
      after: (seconds: unknown, fn: unknown): void => {
        if (typeof seconds !== 'number' || !(seconds >= 0) || typeof fn !== 'function') {
          throw new Error('ctx.after(seconds, fn) needs a non-negative number and a function');
        }
        const timerId = this.nextTimerId++;
        this.timers.set(timerId, fn as () => unknown);
        push({ kind: 'timer', timerId, at: this.snapshot.time + seconds });
      },
      setTickPeriod: (seconds: unknown): void => {
        if (typeof seconds !== 'number' || !(seconds > 0)) {
          throw new Error('ctx.setTickPeriod(seconds) needs a positive number');
        }
        push({ kind: 'tickPeriod', seconds });
      },
      random: seededRandom(seed),
      log: (...parts: unknown[]): void => {
        push({
          kind: 'log',
          text: parts
            .map((part) => (typeof part === 'string' ? part : JSON.stringify(part)))
            .join(' '),
        });
      },
      raise: (issue: unknown): void => {
        const fields = (typeof issue === 'object' && issue !== null ? issue : {}) as Record<
          string,
          unknown
        >;
        const text = (key: string, fallback: string): string => {
          const value = fields[key];
          return typeof value === 'string' && value !== '' ? value : fallback;
        };
        const severity = fields.severity;
        push({
          kind: 'issue',
          ruleId: text('ruleId', 'PART-SCRIPT-ISSUE'),
          severity: severity === 'error' || severity === 'info' ? severity : 'warning',
          title: text('title', 'The part reported a problem'),
          explanation: text('explanation', ''),
          suggestion: text('suggestion', ''),
        });
      },
    };
    // Live views: the script keeps one ctx for its whole life, so these read through
    // to whatever the current callback was given.
    Object.defineProperties(ctx, {
      ctl: { enumerable: true, get: () => this.snapshot.controls },
      time: { enumerable: true, get: () => this.snapshot.time },
      state: {
        enumerable: true,
        get: () => this.state,
        set: (value: Record<string, unknown>) => {
          this.state = value;
        },
      },
    });
    for (const name of NOT_YET) {
      Object.defineProperty(ctx, name, {
        get() {
          throw new Error(`ctx.${name} is not available in this build yet`);
        },
      });
    }
    this.ctx = ctx;
  }

  async run(
    callback: ScriptCallback | 'timer',
    args: readonly unknown[],
    snapshot: ScriptSnapshot,
  ): Promise<{ effects: ScriptEffect[]; state: Record<string, unknown> }> {
    this.snapshot = snapshot;
    this.effects = [];
    if (callback === 'timer') {
      const timerId = Number(args[0]);
      const fn = this.timers.get(timerId);
      this.timers.delete(timerId);
      await fn?.();
    } else {
      // Called as a method so `this` inside the script is its own exported object.
      await this.callbacks[callback]?.(this.ctx, ...args);
    }
    return { effects: this.effects, state: this.state };
  }
}

/**
 * Locks the environment down and starts serving the simulation's requests.
 * Call once, as the first thing the Worker does.
 */
export function startGuest(port: GuestPort): void {
  lockDown(globalThis);
  const instances = new Map<string, GuestInstance>();

  const load = async (message: Extract<HostToGuest, { type: 'load' }>): Promise<GuestToHost> => {
    // The key makes the URL unique, so two instances of one part get separate modules.
    const text = `${message.source}\n//# sourceURL=part-script:${encodeURIComponent(message.key)}`;
    const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(text)}`;
    const module = (await import(/* @vite-ignore */ url)) as { default?: unknown };
    const exported = module.default;
    if (typeof exported !== 'object' || exported === null) {
      throw new Error('the script must "export default" an object with its callbacks');
    }
    const callbacks: Callbacks = {};
    const defined: ScriptCallback[] = [];
    for (const name of SCRIPT_CALLBACKS) {
      const value = (exported as Record<string, unknown>)[name];
      if (value === undefined) continue;
      if (typeof value !== 'function') throw new Error(`"${name}" must be a function`);
      callbacks[name] = value.bind(exported) as (...args: unknown[]) => unknown;
      defined.push(name);
    }
    if (defined.length === 0) {
      throw new Error(`the script defines none of the callbacks ${SCRIPT_CALLBACKS.join(', ')}`);
    }
    instances.set(
      message.key,
      new GuestInstance(callbacks, message.pins, message.props, message.seed),
    );
    return { type: 'loaded', key: message.key, callbacks: defined };
  };

  const describe = (error: unknown): string =>
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);

  port.onMessage((message) => {
    switch (message.type) {
      case 'load':
        load(message).then(
          (reply) => {
            port.post(reply);
          },
          (error: unknown) => {
            port.post({ type: 'loadFailed', key: message.key, message: describe(error) });
          },
        );
        break;
      case 'unload':
        instances.delete(message.key);
        break;
      case 'call': {
        const instance = instances.get(message.key);
        if (instance === undefined) {
          port.post({
            type: 'failure',
            id: message.id,
            message: `no script is loaded for "${message.key}"`,
          });
          break;
        }
        instance.run(message.callback, message.args, message.snapshot).then(
          ({ effects, state }) => {
            try {
              port.post({ type: 'result', id: message.id, effects, state });
            } catch {
              port.post({
                type: 'failure',
                id: message.id,
                message: 'ctx.state must hold plain data only (numbers, text, lists, objects)',
              });
            }
          },
          (error: unknown) => {
            port.post({ type: 'failure', id: message.id, message: describe(error) });
          },
        );
        break;
      }
    }
  });
  port.post({ type: 'ready' });
}
