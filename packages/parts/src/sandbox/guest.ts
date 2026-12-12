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

/** A value as a script author would write it, for an error message. */
function describeValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || typeof value === 'function') return typeof value;
  try {
    return JSON.stringify(value);
  } catch {
    return typeof value;
  }
}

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
const NOT_YET = ['onewire'] as const;

/** A byte, from whatever a handler returned. */
const toByte = (value: unknown): number => (Number(value) & 0xff) >>> 0;

type Callbacks = Partial<Record<ScriptCallback, (...args: unknown[]) => unknown>>;

/** One loaded script with everything its `ctx` refers to. */
class GuestInstance {
  readonly callbacks: Callbacks;
  readonly ctx: Record<string, unknown>;
  state: Record<string, unknown> = {};
  private snapshot: ScriptSnapshot = EMPTY_SNAPSHOT;
  private effects: ScriptEffect[] = [];
  private readonly timers = new Map<number, (ctx: unknown) => unknown>();
  private nextTimerId = 1;
  /** Handlers of the protocol helpers, by helper id. */
  private readonly helpers = new Map<number, (what: string, data: unknown) => unknown>();
  private nextHelperId = 1;

  constructor(
    callbacks: Callbacks,
    pins: readonly string[],
    props: Readonly<Record<string, unknown>>,
    seed: number,
    display?: { readonly width: number; readonly height: number },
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

    const pinName = (value: unknown, fallback: string): string => {
      const name = value === undefined ? fallback : value;
      if (typeof name !== 'string' || !pinIds.has(name)) {
        throw new Error(`the part has no pin "${describeValue(name)}" (pins: ${pins.join(', ')})`);
      }
      return name;
    };
    const optionalPin = (value: unknown, fallback: string): string | null =>
      value === null
        ? null
        : value === undefined && !pinIds.has(fallback)
          ? null
          : pinName(value, fallback);
    const helper = (handler: (what: string, data: unknown) => unknown): number => {
      const id = this.nextHelperId++;
      this.helpers.set(id, handler);
      return id;
    };
    const handlersOf = (value: unknown): Record<string, unknown> =>
      typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    const call = (fn: unknown, ...args: unknown[]): unknown =>
      typeof fn === 'function' ? (fn as (...a: unknown[]) => unknown)(...args) : undefined;
    /** Waits for what a callback returned when it is a promise, and gives nothing back. */
    const settled = (value: unknown): Promise<undefined> | undefined =>
      value instanceof Promise ? value.then(() => undefined) : undefined;

    const frequencyOf = (value: unknown, fallback: number, what: string): number => {
      const frequency = value === undefined ? fallback : value;
      if (typeof frequency !== 'number' || !(frequency > 0)) {
        throw new Error(
          `${what} needs a positive frequency in Hz, got ${describeValue(frequency)}`,
        );
      }
      return frequency;
    };
    const bytesOf = (data: unknown): number[] =>
      data === undefined
        ? []
        : typeof data === 'string'
          ? Array.from(data, (character) => character.charCodeAt(0) & 0xff)
          : Array.isArray(data)
            ? data.map(toByte)
            : [toByte(data)];
    const i2c = Object.freeze({
      master: (options: unknown): object => {
        const handlers = handlersOf(options);
        const sda = pinName(handlers.sda, 'SDA');
        const scl = pinName(handlers.scl, 'SCL');
        const frequency = frequencyOf(handlers.frequency, 100e3, 'ctx.i2c.master({ frequency })');
        const transfer = (address: unknown, write: unknown, read: unknown, done: unknown): void => {
          if (
            typeof address !== 'number' ||
            !Number.isInteger(address) ||
            address < 0 ||
            address > 127
          ) {
            throw new Error(`an I2C transfer needs a 7-bit address, got ${describeValue(address)}`);
          }
          const count = read === undefined ? 0 : read;
          if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
            throw new Error(
              `an I2C read needs a whole number of bytes, got ${describeValue(count)}`,
            );
          }
          const id = helper((_what, data) => {
            const result = handlersOf(data);
            this.helpers.delete(id);
            // A callback that returns a promise holds the call until it settles.
            return settled(call(done, result.bytes, result.ack));
          });
          push({
            kind: 'i2cTransfer',
            helper: id,
            sda,
            scl,
            frequency,
            address,
            write: bytesOf(write),
            read: count,
          });
        };
        return Object.freeze({
          write: (address: unknown, bytes: unknown, done?: unknown): void => {
            transfer(address, bytes, 0, (_bytes: unknown, ack: unknown) => call(done, ack));
          },
          read: (address: unknown, count: unknown, done: unknown): void => {
            transfer(address, [], count, done);
          },
          transfer,
        });
      },
      device: (address: unknown, options: unknown): void => {
        if (
          typeof address !== 'number' ||
          !Number.isInteger(address) ||
          address < 0 ||
          address > 127
        ) {
          throw new Error(
            `ctx.i2c.device(address, …) needs a 7-bit address, got ${String(address)}`,
          );
        }
        const handlers = handlersOf(options);
        const id = helper((what, data) => {
          if (what === 'write') {
            (data as number[]).forEach((byte, index) => call(handlers.onWrite, byte, index));
            return undefined;
          }
          return toByte(call(handlers.onRead) ?? 0xff);
        });
        push({
          kind: 'i2cDevice',
          helper: id,
          address,
          sda: pinName(handlers.sda, 'SDA'),
          scl: pinName(handlers.scl, 'SCL'),
        });
      },
    });
    const spi = Object.freeze({
      master: (options: unknown): object => {
        const handlers = handlersOf(options);
        const cs = optionalPin(handlers.cs, 'CS');
        const sck = pinName(handlers.sck, 'SCK');
        const mosi = optionalPin(handlers.mosi, 'MOSI');
        const miso = optionalPin(handlers.miso, 'MISO');
        const frequency = frequencyOf(handlers.frequency, 1e6, 'ctx.spi.master({ frequency })');
        return Object.freeze({
          transfer: (bytes: unknown, done?: unknown): void => {
            const id = helper((_what, data) => {
              this.helpers.delete(id);
              return settled(call(done, handlersOf(data).bytes));
            });
            push({
              kind: 'spiTransfer',
              helper: id,
              cs,
              sck,
              mosi,
              miso,
              frequency,
              bytes: bytesOf(bytes),
            });
          },
        });
      },
      device: (options: unknown): void => {
        const handlers = handlersOf(options);
        const id = helper((_what, data) => toByte(call(handlers.onTransfer, data) ?? 0xff));
        push({
          kind: 'spiDevice',
          helper: id,
          cs: pinName(handlers.cs, 'CS'),
          sck: pinName(handlers.sck, 'SCK'),
          mosi: optionalPin(handlers.mosi, 'MOSI'),
          miso: optionalPin(handlers.miso, 'MISO'),
        });
      },
    });
    const uart = (options: unknown): object => {
      const handlers = handlersOf(options);
      const baud = handlers.baud === undefined ? 9600 : handlers.baud;
      if (typeof baud !== 'number' || !(baud > 0)) {
        throw new Error(`ctx.uart({ baud }) needs a positive number, got ${describeValue(baud)}`);
      }
      const id = helper((_what, data) => call(handlers.onByte, data));
      push({
        kind: 'uartPort',
        helper: id,
        rx: optionalPin(handlers.rx, 'RX'),
        tx: optionalPin(handlers.tx, 'TX'),
        baud,
      });
      return Object.freeze({
        write: (data: unknown): void => {
          push({ kind: 'uartWrite', helper: id, bytes: bytesOf(data) });
        },
      });
    };
    const pwm = (id: unknown): object => {
      // The host measures every logic pin on every edge; asking changes nothing it watches.
      const name = pinName(id, '');
      const view = (): { duty: number; frequency: number } =>
        this.snapshot.pins[name]?.pwm ?? { duty: 0, frequency: 0 };
      return Object.freeze({
        get duty(): number {
          return view().duty;
        },
        get frequency(): number {
          return view().frequency;
        },
      });
    };
    const displayBuffer =
      display === undefined ? null : new Uint8ClampedArray(display.width * display.height * 4);
    const screen = Object.freeze({
      get buffer(): Uint8ClampedArray {
        if (displayBuffer === null) {
          throw new Error('the part has no screen: give it "visual.display" to use ctx.display');
        }
        return displayBuffer;
      },
      width: display?.width ?? 0,
      height: display?.height ?? 0,
      flush: (): void => {
        if (displayBuffer === null) {
          throw new Error('the part has no screen: give it "visual.display" to use ctx.display');
        }
        push({ kind: 'display', pixels: displayBuffer.slice() });
      },
    });
    const audio = Object.freeze({
      tone: (frequency: unknown, volume: unknown = 1): void => {
        if (typeof frequency !== 'number' || !(frequency >= 0)) {
          throw new Error(
            `ctx.audio.tone(frequency, volume) needs a frequency of 0 Hz or more, got ${String(frequency)}`,
          );
        }
        const level = typeof volume === 'number' ? Math.min(1, Math.max(0, volume)) : 1;
        push({ kind: 'tone', frequency, volume: level });
      },
    });

    const ctx: Record<string, unknown> = {
      pin,
      i2c,
      spi,
      uart,
      pwm,
      display: screen,
      audio,
      prop: Object.freeze({ ...props }),
      after: (seconds: unknown, fn: unknown): void => {
        if (typeof seconds !== 'number' || !(seconds >= 0) || typeof fn !== 'function') {
          throw new Error('ctx.after(seconds, fn) needs a non-negative number and a function');
        }
        const timerId = this.nextTimerId++;
        this.timers.set(timerId, fn as (ctx: unknown) => unknown);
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
    callback: ScriptCallback | 'timer' | 'helper',
    args: readonly unknown[],
    snapshot: ScriptSnapshot,
  ): Promise<{ effects: ScriptEffect[]; state: Record<string, unknown>; value?: unknown }> {
    this.snapshot = snapshot;
    this.effects = [];
    if (callback === 'timer') {
      const timerId = Number(args[0]);
      const fn = this.timers.get(timerId);
      this.timers.delete(timerId);
      await fn?.(this.ctx);
    } else if (callback === 'helper') {
      const handler = this.helpers.get(Number(args[0]));
      const value: unknown = await handler?.(String(args[1]), args[2]);
      return { effects: this.effects, state: this.state, value };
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
  let loads = 0;

  const load = async (message: Extract<HostToGuest, { type: 'load' }>): Promise<GuestToHost> => {
    // The key and a count of loads make the URL unique: two instances of one part get
    // separate modules, and a script loaded again (a new run) starts from a fresh module
    // instead of the one the browser has cached, with its variables as the last run left them.
    loads += 1;
    const text = `${message.source}\n//# sourceURL=part-script:${encodeURIComponent(message.key)}/${String(loads)}`;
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
      new GuestInstance(callbacks, message.pins, message.props, message.seed, message.display),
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
          ({ effects, state, value }) => {
            try {
              port.post({
                type: 'result',
                id: message.id,
                effects,
                state,
                ...(value === undefined ? {} : { value }),
              });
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
