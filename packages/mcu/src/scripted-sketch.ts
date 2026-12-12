import type { NodeName } from '@circuit-sim/core';
import type { LoadedPart, ScriptedDescriptor } from '@circuit-sim/parts';
import type { BoardPins } from './board.ts';

/**
 * Scripted mode (SPEC 7.3): a JavaScript sketch with an Arduino-like API, run in the part
 * script sandbox on any board. It is not firmware: the code takes no simulated time of its
 * own; time passes in `await delay()`, in bus transfers, and between two calls of `loop()`.
 */

/** Simulated time between the end of one `loop()` and the start of the next, s. */
export const LOOP_GAP = 100e-6;

/** The control a scripted sketch receives Serial Monitor input on. */
export const SERIAL_CONTROL = '__serial';

/** The file of the project that holds a scripted sketch. */
export const SKETCH_FILE = 'sketch.js';

/** What the API needs to know of the board beyond its pins. */
interface SketchBoard {
  /** Sketch number → board pin id. */
  readonly pins: Readonly<Record<number, string>>;
  readonly analogNames: Readonly<Record<string, number>>;
  readonly ledBuiltin: number | null;
  readonly adcBits: number;
  /** A fixed full-scale voltage, or the board pin whose voltage is full scale. */
  readonly adcReference: number | string;
  readonly pwmFrequency: number;
  readonly i2c: { readonly sda: string; readonly scl: string } | null;
  readonly spi: { readonly sck: string; readonly mosi: string; readonly miso: string } | null;
}

function pinWith(part: LoadedPart, fn: string, among: ReadonlySet<string>): string | undefined {
  return part.definition.pins.find(
    (pin) => among.has(pin.id) && (pin.functions ?? []).some((name) => name.toUpperCase() === fn),
  )?.id;
}

function sketchBoard(part: LoadedPart, board: BoardPins): SketchBoard {
  const pins: Record<number, string> = {};
  const analogNames: Record<string, number> = {};
  for (const pin of board.pins) {
    if (pin.number === undefined) continue;
    pins[pin.number] ??= pin.id;
    if (/^A\d+$/.test(pin.id)) analogNames[pin.id] = pin.number;
  }
  const ids = new Set(board.pins.map((pin) => pin.id));
  const sda = pinWith(part, 'I2C_SDA', ids);
  const scl = pinWith(part, 'I2C_SCL', ids);
  const sck = pinWith(part, 'SPI_SCK', ids);
  const mosi = pinWith(part, 'SPI_MOSI', ids);
  const miso = pinWith(part, 'SPI_MISO', ids);
  const model = part.definition.model;
  const esp32 = model.kind === 'mcu' && model.core === 'esp32';
  const supplyPin =
    part.definition.pins.find((pin) => pin.logic?.relativeTo !== undefined)?.logic?.relativeTo ??
    part.definition.pins.find((pin) => pin.type === 'power_out')?.id ??
    '';
  return {
    pins,
    analogNames,
    ledBuiltin: esp32 ? 2 : pins[13] === undefined ? null : 13,
    adcBits: board.adcBits,
    adcReference: typeof board.adcReference === 'number' ? board.adcReference : supplyPin,
    pwmFrequency: esp32 ? 1000 : 490,
    i2c: sda === undefined || scl === undefined ? null : { sda, scl },
    spi: sck === undefined || mosi === undefined || miso === undefined ? null : { sck, mosi, miso },
  };
}

/** The part-script module that runs `sketch` on the board. */
export function sketchModule(part: LoadedPart, board: BoardPins, sketch: string): string {
  const facts = sketchBoard(part, board);
  const reference =
    typeof facts.adcReference === 'number'
      ? String(facts.adcReference)
      : `__ctx.pin(${JSON.stringify(facts.adcReference)}).voltage`;
  const analogConstants = Object.entries(facts.analogNames)
    .map(([name, number]) => `const ${name} = ${String(number)};`)
    .join('\n');
  return `// Scripted mode: the Arduino-like API, then the sketch. Not firmware.
const __PINS = ${JSON.stringify(facts.pins)};
const __I2C = ${JSON.stringify(facts.i2c)};
const __SPI = ${JSON.stringify(facts.spi)};
const __INPUT_ONLY = new Set(${JSON.stringify(board.pins.filter((pin) => pin.inputOnly).map((pin) => pin.id))});
const HIGH = 1, LOW = 0, INPUT = 0, OUTPUT = 1, INPUT_PULLUP = 2, INPUT_PULLDOWN = 3;
const RISING = 'rising', FALLING = 'falling', CHANGE = 'both';
const DEC = 10, HEX = 16, OCT = 8, BIN = 2;
const LSBFIRST = 0, MSBFIRST = 1;
const SPI_MODE0 = 0, SPI_MODE1 = 1, SPI_MODE2 = 2, SPI_MODE3 = 3;
${facts.ledBuiltin === null ? '' : `const LED_BUILTIN = ${String(facts.ledBuiltin)};`}
${analogConstants}
let __ctx = null;
let __park = null;
const __rx = [];
const __pwm = new Map();
const __isr = new Map();

function __id(n) {
  const id = typeof n === 'string' ? n : __PINS[n];
  if (id === undefined) throw new Error('pin ' + String(n) + ' is not a pin of this board');
  return id;
}
function __pin(n) { return __ctx.pin(__id(n)); }
function __output(n) {
  const id = __id(n);
  if (!__INPUT_ONLY.has(id)) return true;
  __ctx.raise({
    ruleId: 'MCU-PIN-CAPABILITY',
    severity: 'error',
    title: id + ' cannot be an output',
    explanation: 'The sketch makes ' + id + ' an output, but the chip has no output driver on that pin: it can only read. It stays an input.',
    suggestion: 'Use a pin that can be an output for this.',
  });
  return false;
}
function __parked() {
  return new Promise((resolve, reject) => { __park = { resolve, reject }; });
}
function __yield() { const park = __park; __park = null; if (park) park.resolve(); }
function __wait(seconds) {
  return new Promise((resume) => {
    __ctx.after(Math.max(0, seconds), (ctx) => {
      __ctx = ctx;
      const held = __parked();
      resume();
      return held;
    });
    __yield();
  });
}
function __unavailable(name) {
  return () => { throw new Error(name + '() is not available in scripted mode'); };
}

function pinMode(n, mode) {
  const pin = __pin(n);
  __stopPwm(n);
  if (mode === OUTPUT) {
    if (__output(n)) { pin.pull('none'); pin.mode('output'); }
    return;
  }
  pin.mode('input');
  pin.pull(mode === INPUT_PULLUP ? 'up' : mode === INPUT_PULLDOWN ? 'down' : 'none');
}
function digitalWrite(n, value) {
  __stopPwm(n);
  if (__INPUT_ONLY.has(__id(n))) { __output(n); return; }
  __pin(n).write(Boolean(value));
}
function digitalRead(n) { return __pin(n).read() ? HIGH : LOW; }
function analogRead(n) {
  const top = ${String(2 ** facts.adcBits - 1)};
  const full = ${reference};
  const value = full > 0 ? Math.round((__pin(n).voltage / full) * top) : 0;
  return Math.min(top, Math.max(0, value));
}
function __stopPwm(n) { __pwm.delete(__id(n)); }
function __startPwm(n, duty, frequency) {
  const id = __id(n);
  const pin = __pin(n);
  __pwm.delete(id);
  if (!__output(n)) return;
  pin.pull('none');
  pin.mode('output');
  if (!(duty > 0) || duty >= 1 || !(frequency > 0)) { pin.write(duty >= 1); return; }
  const state = {};
  __pwm.set(id, state);
  const period = 1 / frequency;
  const edge = (ctx, high) => {
    if (__pwm.get(id) !== state) return;
    ctx.pin(id).write(high);
    ctx.after((high ? duty : 1 - duty) * period, (next) => edge(next, !high));
  };
  edge(__ctx, true);
}
function analogWrite(n, value) { __startPwm(n, Math.min(255, Math.max(0, value)) / 255, ${String(facts.pwmFrequency)}); }
function tone(n, frequency, duration) {
  __startPwm(n, 0.5, frequency);
  if (duration !== undefined) __ctx.after(duration / 1000, () => { noTone(n); __pin(n).write(false); });
}
function noTone(n) { __stopPwm(n); __pin(n).write(false); }
const __ledc = new Map();
function ledcSetup(channel, frequency, bits) { __ledc.set(channel, { frequency, bits, pins: [] }); return frequency; }
function ledcAttachPin(n, channel) { __ledc.get(channel)?.pins.push(n); }
function ledcAttach(n, frequency, bits) { __ledc.set('pin' + String(n), { frequency, bits, pins: [n] }); return true; }
function ledcWrite(channelOrPin, duty) {
  const channel = __ledc.get(channelOrPin) ?? __ledc.get('pin' + String(channelOrPin));
  if (channel === undefined) throw new Error('ledcWrite(): set the channel up first with ledcSetup() and ledcAttachPin(), or ledcAttach()');
  for (const n of channel.pins) __startPwm(n, duty / (2 ** channel.bits - 1), channel.frequency);
}

function millis() { return Math.floor(__ctx.time * 1000); }
function micros() { return Math.floor(__ctx.time * 1e6); }
function delay(ms) { return __wait(ms / 1000); }
function delayMicroseconds(us) { return __wait(us / 1e6); }
function yieldTime() { return __wait(0); }

function map(x, inMin, inMax, outMin, outMax) {
  return Math.trunc(((x - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin);
}
function constrain(x, low, high) { return Math.min(high, Math.max(low, x)); }
function random(a, b) {
  const low = b === undefined ? 0 : a;
  const high = b === undefined ? a : b;
  return Math.floor(low + __ctx.random() * (high - low));
}
function digitalPinToInterrupt(n) { return n; }
function attachInterrupt(n, handler, mode) { __isr.set(__id(n), handler); __pin(n).watch({ edge: mode }); }
function detachInterrupt(n) { __isr.delete(__id(n)); }
const pulseIn = __unavailable('pulseIn');
const shiftIn = __unavailable('shiftIn');
function shiftOut(dataPin, clockPin, order, value) {
  for (let k = 0; k < 8; k++) {
    const bit = order === LSBFIRST ? (value >> k) & 1 : (value >> (7 - k)) & 1;
    digitalWrite(dataPin, bit);
    digitalWrite(clockPin, HIGH);
    digitalWrite(clockPin, LOW);
  }
}

function __format(value, format) {
  if (typeof value === 'number') {
    if (Number.isInteger(value) && (format === BIN || format === OCT || format === HEX)) {
      return (value >>> 0).toString(format).toUpperCase();
    }
    if (Number.isInteger(value) && (format === undefined || format === DEC)) return String(value);
    return value.toFixed(format === undefined ? 2 : format);
  }
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}
const Serial = {
  begin() {},
  end() {},
  print(value, format) { __ctx.log(__format(value, format)); },
  println(value, format) { __ctx.log((value === undefined ? '' : __format(value, format)) + '\\r\\n'); },
  write(value) {
    if (typeof value === 'number') __ctx.log(String.fromCharCode(value & 255));
    else __ctx.log(String(value));
    return 1;
  },
  printf(...parts) { __ctx.log(parts.join('')); },
  available() { return __rx.length; },
  read() { return __rx.length > 0 ? __rx.shift() : -1; },
  peek() { return __rx.length > 0 ? __rx[0] : -1; },
  readString() { const text = String.fromCharCode(...__rx); __rx.length = 0; return text; },
  flush() {},
};

let __bus = null;
let __address = 0;
let __out = [];
let __in = [];
function __bytes(value) {
  if (typeof value === 'string') return Array.from(value, (c) => c.charCodeAt(0) & 255);
  if (Array.isArray(value) || value instanceof Uint8Array) return Array.from(value, (b) => b & 255);
  return [value & 255];
}
const Wire = {
  begin() {
    if (__I2C === null) throw new Error('this board has no I2C pins');
    __bus = __ctx.i2c.master({ sda: __I2C.sda, scl: __I2C.scl, frequency: 100000 });
  },
  setClock(frequency) { __bus = __ctx.i2c.master({ sda: __I2C.sda, scl: __I2C.scl, frequency }); },
  beginTransmission(address) { __address = address; __out = []; },
  write(value) { const bytes = __bytes(value); __out.push(...bytes); return bytes.length; },
  endTransmission() {
    if (__bus === null) throw new Error('call Wire.begin() first');
    return new Promise((resolve) => {
      __bus.write(__address, __out, (ack) => { const held = __parked(); resolve(ack ? 0 : 2); return held; });
      __yield();
    });
  },
  requestFrom(address, count) {
    if (__bus === null) throw new Error('call Wire.begin() first');
    return new Promise((resolve) => {
      __bus.read(address, count, (bytes, ack) => {
        __in = ack ? Array.from(bytes) : [];
        const held = __parked();
        resolve(__in.length);
        return held;
      });
      __yield();
    });
  },
  available() { return __in.length; },
  read() { return __in.length > 0 ? __in.shift() : -1; },
};
let __spi = null;
const SPI = {
  begin() {
    if (__SPI === null) throw new Error('this board has no SPI pins');
    __spi = __ctx.spi.master({ ...__SPI, frequency: 4000000 });
  },
  beginTransaction(settings) {
    __spi = __ctx.spi.master({ ...__SPI, frequency: settings?.frequency ?? 4000000 });
  },
  endTransaction() {},
  transfer(value) {
    if (__spi === null) throw new Error('call SPI.begin() first');
    const many = typeof value !== 'number';
    return new Promise((resolve) => {
      __spi.transfer(__bytes(value), (bytes) => {
        const held = __parked();
        resolve(many ? Array.from(bytes) : (bytes[0] ?? 0));
        return held;
      });
      __yield();
    });
  },
};
function SPISettings(frequency, order, mode) { return { frequency, order, mode }; }

async function __main(setup, loop) {
  try {
    if (setup !== undefined) await setup();
    if (loop === undefined) { __yield(); return; }
    for (;;) {
      await loop();
      await __wait(${String(LOOP_GAP)});
    }
  } catch (error) {
    const park = __park;
    __park = null;
    if (park !== null) park.reject(error);
  }
}

// ----- the sketch -------------------------------------------------------------------------
${sketch}
// ------------------------------------------------------------------------------------------

export default {
  init(ctx) {
    __ctx = ctx;
    const held = __parked();
    void __main(
      typeof setup === 'function' ? setup : undefined,
      typeof loop === 'function' ? loop : undefined,
    );
    return held;
  },
  onPinChange(ctx, pin) {
    __ctx = ctx;
    const handler = __isr.get(pin);
    if (handler !== undefined) handler();
  },
  onControl(ctx, id, value) {
    __ctx = ctx;
    if (id === ${JSON.stringify(SERIAL_CONTROL)} && typeof value === 'string') {
      for (const character of value) __rx.push(character.charCodeAt(0) & 255);
    }
  },
};
`;
}

/** The co-simulation of a board in scripted mode: its pins are the board's own. */
export function describeScriptedBoard(
  part: LoadedPart,
  board: BoardPins,
  sketch: string,
  options: { readonly nodeOf: (pinId: string) => NodeName; readonly seed: number },
): ScriptedDescriptor {
  return {
    instanceId: board.instanceId,
    source: sketchModule(part, board, sketch),
    pins: board.pins.map((pin) => ({
      id: pin.id,
      node: pin.node,
      supply: pin.supply,
      ground: pin.ground,
      reference: pin.reference,
      vil: pin.vil,
      vih: pin.vih,
      fractional: pin.fractional,
      rOut: pin.rOut,
    })),
    pinIds: part.definition.pins.map((pin) => pin.id),
    nodes: Object.fromEntries(part.definition.pins.map((pin) => [pin.id, options.nodeOf(pin.id)])),
    ground: board.ground,
    props: {},
    controls: {},
    seed: options.seed,
  };
}
